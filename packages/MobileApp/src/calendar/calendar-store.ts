/**
 * @fileoverview Reactive singleton store powering Mobile App User Calendars (both the
 * collapsible Today strip inside Unified Inbox and the full Agenda/Day/Week/Month Calendar surface).
 *
 * Consumes pure L0 engines from `@memberjunction/calendar-core` (`CalendarWindowCache`,
 * `BuildCalendarCacheScopeKey`, `ComputeAdjacentPrefetchWindows`, `ComputeCalendarVisibleWindow`,
 * `ComputeFetchWindowForMode`, `ComputeMyDaySummary` — zero duplicated calendar math, caching,
 * or conflict logic), persists `CalendarViewMode` and `HiddenCalendarSourceIDs` via
 * `UserInfoEngine.Instance` (`INBOX_USER_SETTINGS_KEY`), and enforces monotonic request-generation
 * & session-generation guards, pending-window reload on mutation invalidation, field-level
 * optimistic RSVP with revisioned rollback, and out-of-window deep-link resolution.
 */

import { useSyncExternalStore } from 'react';
import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { BaseSingleton, UUIDsEqual } from '@memberjunction/global';
import {
    AddCalendarDays,
    BuildCalendarCacheScopeKey,
    CalendarWindowCache,
    ComputeAdjacentPrefetchWindows,
    ComputeCalendarVisibleWindow,
    ComputeFetchWindowForMode,
    ComputeMyDaySummary,
    ComputeWorkweekDateKeys,
    FormatCalendarDateKey,
    ParseCalendarDateKey,
    type CalendarEventDraftInput,
    type CalendarEventDossierModel,
    type CalendarEventModel,
    type CalendarIncompleteSourceModel,
    type CalendarMode,
    type CalendarResponseStatus,
    type CalendarRsvpAction,
    type CalendarSourceSummary,
    type CalendarWindowCacheStats,
    type CalendarWindowFetchResult,
} from '@memberjunction/calendar-core';
import {
    CancelMobileCalendarEventInMJ,
    CreateMobileCalendarEventInMJ,
    ListMobileCalendarEventsFromMJ,
    ListMobileCalendarSourcesFromMJ,
    LoadMobileCalendarEventDossierFromMJ,
    RespondToMobileCalendarEventInMJ,
    UpdateMobileCalendarEventInMJ,
    type MobileCalendarMutationResult,
} from '@/data/services/mobile-calendar';
import {
    DEFAULT_MOBILE_CALENDAR_VIEW_MODE,
    ExtractMobileInboxCalendarPrefs,
    LoadMobileInboxUserSettings,
    QueueMobileInboxUserSettingsPatch,
} from '@/data/services/mobile-inbox-user-settings';

export type MobileCalendarViewMode = CalendarMode;

const CALENDAR_WINDOW_LOOKBACK_DAYS = 7; // 1 week lookback for mobile agenda scrolling
const CALENDAR_WINDOW_LOOKAHEAD_DAYS = 21; // 3 weeks lookahead for mobile agenda & upcoming strip
const ADJACENT_PREFETCH_DEBOUNCE_MS = 120; // avoids speculative background fetches while rapidly swiping weeks/months

export interface MobileCalendarStoreSnapshot {
    readonly Available: boolean;
    readonly Loaded: boolean;
    readonly Loading: boolean;
    readonly Error: string | null;
    readonly Sources: readonly CalendarSourceSummary[];
    readonly Events: readonly CalendarEventModel[];
    readonly MyDayEvents: readonly CalendarEventModel[];
    readonly IncompleteSources: readonly CalendarIncompleteSourceModel[];
    readonly LoadedWindowStartIso: string | null;
    readonly LoadedWindowEndIso: string | null;
    readonly AnchorDateKey: string;
    readonly ViewMode: MobileCalendarViewMode;
    readonly HiddenSourceIDs: readonly string[];
    readonly ActiveDossier: CalendarEventDossierModel | null;
    readonly DossierLoading: boolean;
    readonly PendingRsvpEventIDs: readonly string[];
    readonly RsvpErrorByEventID: Readonly<Record<string, string>>;
    readonly CalendarDataVersion: number;
}

type StoreListener = () => void;

function buildInitialSnapshot(): MobileCalendarStoreSnapshot {
    return {
        Available: false,
        Loaded: false,
        Loading: false,
        Error: null,
        Sources: [],
        Events: [],
        MyDayEvents: [],
        IncompleteSources: [],
        LoadedWindowStartIso: null,
        LoadedWindowEndIso: null,
        AnchorDateKey: FormatCalendarDateKey(new Date()),
        ViewMode: DEFAULT_MOBILE_CALENDAR_VIEW_MODE,
        HiddenSourceIDs: [],
        ActiveDossier: null,
        DossierLoading: false,
        PendingRsvpEventIDs: [],
        RsvpErrorByEventID: {},
        CalendarDataVersion: 0,
    };
}

function mapRsvpActionToStatus(action: CalendarRsvpAction): CalendarResponseStatus {
    switch (action) {
        case 'Accept':
            return 'Accepted';
        case 'TentativelyAccept':
            return 'Tentative';
        case 'Decline':
            return 'Declined';
    }
}

/**
 * Computes the 5 date keys displayed by Mobile Calendar's top day strip AND Week-mode event
 * columns. Weekdays return Monday–Friday; Saturday/Sunday shift to Wednesday–Sunday so the
 * anchored weekend date is always visible, highlighted, and 1-to-1 aligned across headers,
 * event columns, and the loaded data window.
 */
export function ComputeMobileVisibleWeekDateKeys(anchorDateKey: string): string[] {
    const workweekKeys = ComputeWorkweekDateKeys(anchorDateKey);
    if (workweekKeys.includes(anchorDateKey)) {
        return workweekKeys;
    }
    const d = ParseCalendarDateKey(anchorDateKey);
    const startOffset = d.getDay() === 6 ? -3 : -4; // Wed..Sun so Saturday/Sunday anchor is always visible and highlighted
    return Array.from({ length: 5 }, (_, i) => AddCalendarDays(anchorDateKey, startOffset + i));
}

function visibleWeekBoundsMs(anchorDateKey: string): { StartMs: number; EndMs: number } {
    const keys = ComputeMobileVisibleWeekDateKeys(anchorDateKey);
    const startMs = ParseCalendarDateKey(keys[0] ?? anchorDateKey).getTime();
    const endMs = ParseCalendarDateKey(AddCalendarDays(keys[keys.length - 1] ?? anchorDateKey, 1)).getTime();
    return { StartMs: startMs, EndMs: endMs };
}

function windowBoundsForAnchor(
    anchorDateKey: string,
    mode: MobileCalendarViewMode = DEFAULT_MOBILE_CALENDAR_VIEW_MODE,
): { StartIso: string; EndIso: string; StartMs: number; EndMs: number } {
    if (mode === 'week') {
        const win = ComputeFetchWindowForMode(mode, anchorDateKey);
        const strip = visibleWeekBoundsMs(anchorDateKey);
        const startMs = Math.min(win.StartMs, strip.StartMs);
        const endMs = Math.max(win.EndMs, strip.EndMs);
        return {
            StartIso: new Date(startMs).toISOString(),
            EndIso: new Date(endMs).toISOString(),
            StartMs: startMs,
            EndMs: endMs,
        };
    }
    if (mode === 'month' || mode === 'day') {
        const win = ComputeFetchWindowForMode(mode, anchorDateKey);
        return {
            StartIso: win.StartIso,
            EndIso: win.EndIso,
            StartMs: win.StartMs,
            EndMs: win.EndMs,
        };
    }
    const startKey = AddCalendarDays(anchorDateKey, -CALENDAR_WINDOW_LOOKBACK_DAYS);
    const endKey = AddCalendarDays(anchorDateKey, CALENDAR_WINDOW_LOOKAHEAD_DAYS);
    const startDate = ParseCalendarDateKey(startKey);
    const endDate = ParseCalendarDateKey(endKey);
    return {
        StartIso: startDate.toISOString(),
        EndIso: endDate.toISOString(),
        StartMs: startDate.getTime(),
        EndMs: endDate.getTime(),
    };
}

function parseCompositeEventKey(eventKey: string): {
    readonly AccountID: string;
    readonly CalendarID: string;
    readonly ExternalEventID: string;
} | null {
    const parts = eventKey.split('::').map((p) => p.trim());
    if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
        return { AccountID: parts[0], CalendarID: parts[1], ExternalEventID: parts[2] };
    }
    return null;
}

/** Shared singleton store managing mobile User Calendar state. */
export class MobileCalendarStore extends BaseSingleton<MobileCalendarStore> {
    private snapshot: MobileCalendarStoreSnapshot = buildInitialSnapshot();
    private readonly listeners = new Set<StoreListener>();
    /** Instance-scoped in-memory L0 window cache — cleared on unmount (`ClearWindowCache`) and user switch (`Reset`). */
    private readonly windowCache = new CalendarWindowCache();
    private sessionGen = 0;
    private listRequestGen = 0;
    private dossierRequestGen = 0;
    private pendingWindow: { StartIso: string; EndIso: string } | null = null;
    private prefetchTimer: ReturnType<typeof setTimeout> | null = null;
    private readonly rsvpRevisionByEvent = new Map<string, number>();
    private responseSeq = 0;
    private readonly authoritativeResponseByEvent = new Map<string, CalendarResponseStatus>();
    private readonly authoritativeResponseSeqByEvent = new Map<string, number>();
    private readonly lastConfirmedRsvpRevByEvent = new Map<string, number>();
    private readonly pendingRsvpStatusByEvent = new Map<string, CalendarResponseStatus>();
    private readonly cancelledEventKeys = new Set<string>();
    private lastKnownUserId: string | null = null;
    /** Per-field revision counters preventing stale background hydration from overwriting user edits. */
    private viewModeRev = 0;
    private hiddenSourcesRev = 0;

    protected constructor() {
        super();
    }

    public static get Instance(): MobileCalendarStore {
        return super.getInstance<MobileCalendarStore>();
    }

    public GetSnapshot(): MobileCalendarStoreSnapshot {
        return this.snapshot;
    }

    public Subscribe(listener: StoreListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Clears only the in-memory {@link CalendarWindowCache} and cancels pending prefetches (e.g., on screen unmount). */
    public ClearWindowCache(): void {
        this.cancelScheduledPrefetch();
        this.windowCache.Clear();
    }

    /** Returns live diagnostics from the instance-scoped {@link CalendarWindowCache}. */
    public GetWindowCacheStats(): CalendarWindowCacheStats {
        return this.windowCache.GetStats();
    }

    /** Resets all state & invalidates every in-flight read/mutation (on sign-out / workspace switch). */
    public Reset(): void {
        this.sessionGen++;
        this.listRequestGen++;
        this.dossierRequestGen++;
        this.pendingWindow = null;
        this.cancelScheduledPrefetch();
        this.windowCache.Clear();
        this.rsvpRevisionByEvent.clear();
        this.responseSeq = 0;
        this.authoritativeResponseByEvent.clear();
        this.authoritativeResponseSeqByEvent.clear();
        this.lastConfirmedRsvpRevByEvent.clear();
        this.pendingRsvpStatusByEvent.clear();
        this.cancelledEventKeys.clear();
        this.lastKnownUserId = null;
        this.viewModeRev = 0;
        this.hiddenSourcesRev = 0;
        this.snapshot = buildInitialSnapshot();
        this.emit();
    }

    private buildCurrentScopeKey(
        sources: readonly CalendarSourceSummary[] = this.snapshot.Sources,
        provider?: IMetadataProvider,
    ): string {
        const md = provider ?? Metadata.Provider;
        const userId = md?.CurrentUser?.ID ?? null;
        if (this.lastKnownUserId && userId && !UUIDsEqual(this.lastKnownUserId, userId)) {
            this.windowCache.Clear();
        }
        if (userId) {
            this.lastKnownUserId = userId;
        }
        return BuildCalendarCacheScopeKey({
            UserID: userId,
            AccountIDs: sources.map((s) => s.AccountID),
            CalendarSourceIDs: sources.map((s) => s.SourceID),
        });
    }

    /** Hydrates `CalendarViewMode` and `HiddenCalendarSourceIDs` from `UserInfoEngine.Instance`. */
    public async HydrateUserSettings(
        provider?: IMetadataProvider,
        contextUser?: UserInfo,
    ): Promise<void> {
        const session = this.sessionGen;
        const capturedViewModeRev = this.viewModeRev;
        const capturedHiddenSourcesRev = this.hiddenSourcesRev;
        const settings = await LoadMobileInboxUserSettings(provider, contextUser);
        if (session !== this.sessionGen) return;
        const prefs = ExtractMobileInboxCalendarPrefs(settings);
        const applyViewMode = this.viewModeRev === capturedViewModeRev;
        const applyHiddenSources = this.hiddenSourcesRev === capturedHiddenSourcesRev;
        const nextViewMode: MobileCalendarViewMode = applyViewMode
            ? prefs.CalendarViewMode
            : this.snapshot.ViewMode;
        const nextHidden = applyHiddenSources
            ? [...prefs.HiddenCalendarSourceIDs]
            : this.snapshot.HiddenSourceIDs;
        const viewChanged = this.snapshot.ViewMode !== nextViewMode;
        const hiddenChanged =
            this.snapshot.HiddenSourceIDs.length !== nextHidden.length ||
            this.snapshot.HiddenSourceIDs.some((id, idx) => !UUIDsEqual(id, nextHidden[idx]));
        if (viewChanged || hiddenChanged) {
            this.snapshot = {
                ...this.snapshot,
                ViewMode: nextViewMode,
                HiddenSourceIDs: nextHidden,
            };
            this.emit();
        }
    }


    private recordAuthoritativeResponse(
        evtKey: string,
        status: CalendarResponseStatus,
        seq: number,
    ): CalendarResponseStatus {
        const prevSeq = this.authoritativeResponseSeqByEvent.get(evtKey) ?? 0;
        if (seq < prevSeq) {
            return this.authoritativeResponseByEvent.get(evtKey) ?? status;
        }
        this.authoritativeResponseSeqByEvent.set(evtKey, seq);
        this.authoritativeResponseByEvent.set(evtKey, status);
        return status;
    }

    /** Injects a deterministic snapshot for unit/component tests. */
    public SetSnapshotForTesting(patch: Partial<MobileCalendarStoreSnapshot>): void {
        this.snapshot = { ...this.snapshot, ...patch };
        if (patch.Events) {
            const seq = ++this.responseSeq;
            for (const evt of patch.Events) {
                this.recordAuthoritativeResponse(evt.ID.toLowerCase(), evt.ResponseStatus, seq);
            }
        }
        this.emit();
    }

    public SetViewMode(mode: MobileCalendarViewMode): void {
        this.viewModeRev += 1;
        if (this.snapshot.ViewMode === mode) return;
        this.snapshot = { ...this.snapshot, ViewMode: mode };
        this.emit();
        void QueueMobileInboxUserSettingsPatch({ CalendarViewMode: mode });
        if (this.snapshot.Loaded) {
            const visible = ComputeCalendarVisibleWindow(mode, this.snapshot.AnchorDateKey);
            const reqStartMs =
                mode === 'week'
                    ? Math.min(visible.StartMs, visibleWeekBoundsMs(this.snapshot.AnchorDateKey).StartMs)
                    : visible.StartMs;
            const reqEndMs =
                mode === 'week'
                    ? Math.max(visible.EndMs, visibleWeekBoundsMs(this.snapshot.AnchorDateKey).EndMs)
                    : visible.EndMs;
            const winStartMs = this.snapshot.LoadedWindowStartIso
                ? Date.parse(this.snapshot.LoadedWindowStartIso)
                : Number.NaN;
            const winEndMs = this.snapshot.LoadedWindowEndIso
                ? Date.parse(this.snapshot.LoadedWindowEndIso)
                : Number.NaN;
            const alreadyCovered =
                Number.isFinite(winStartMs) &&
                Number.isFinite(winEndMs) &&
                reqStartMs >= winStartMs &&
                reqEndMs <= winEndMs;
            if (!alreadyCovered) {
                const { StartIso, EndIso } = windowBoundsForAnchor(this.snapshot.AnchorDateKey, mode);
                void this.LoadWindow(StartIso, EndIso);
            }
        }
    }

    public SetAnchorDateKey(dateKey: string): void {
        if (this.snapshot.AnchorDateKey === dateKey) return;
        this.snapshot = { ...this.snapshot, AnchorDateKey: dateKey };
        this.emit();
        const { StartIso, EndIso } = windowBoundsForAnchor(dateKey, this.snapshot.ViewMode);
        void this.LoadWindow(StartIso, EndIso);
    }

    public ToggleSourceVisibility(sourceID: string): void {
        this.hiddenSourcesRev += 1;
        const exists = this.snapshot.HiddenSourceIDs.some((id) => UUIDsEqual(id, sourceID));
        const nextHidden = exists
            ? this.snapshot.HiddenSourceIDs.filter((id) => !UUIDsEqual(id, sourceID))
            : [...this.snapshot.HiddenSourceIDs, sourceID];
        this.snapshot = { ...this.snapshot, HiddenSourceIDs: nextHidden };
        this.emit();
        void QueueMobileInboxUserSettingsPatch({ HiddenCalendarSourceIDs: nextHidden });
    }

    /** Loads sources, user preferences, and current anchor window events from MJAPI (invalidating cached windows). */
    public async Refresh(): Promise<void> {
        const session = this.sessionGen;
        this.windowCache.InvalidateScope(this.buildCurrentScopeKey());
        this.snapshot = { ...this.snapshot, Loading: true, Error: null };
        this.emit();
        const [srcRes] = await Promise.all([
            ListMobileCalendarSourcesFromMJ(),
            this.HydrateUserSettings().catch(() => undefined),
        ]);
        if (session !== this.sessionGen) return;

        if (!srcRes.Available) {
            this.snapshot = {
                ...this.snapshot,
                Available: false,
                Loaded: true,
                Loading: false,
                Error: null,
            };
            this.emit();
            return;
        }
        if (srcRes.Error) {
            this.snapshot = {
                ...this.snapshot,
                Available: true,
                Loaded: true,
                Loading: false,
                Error: srcRes.Error,
            };
            this.emit();
            return;
        }
        this.snapshot = {
            ...this.snapshot,
            Available: true,
            Sources: srcRes.Sources,
            Error: null,
        };
        this.emit();
        const { StartIso, EndIso } = windowBoundsForAnchor(
            this.snapshot.AnchorDateKey,
            this.snapshot.ViewMode,
        );
        await this.LoadWindow(StartIso, EndIso, { BypassCache: true });
    }

    /**
     * Loads events for `[startIso, endIso]` using L0 {@link CalendarWindowCache} (instant cache
     * hits + silent adjacent window prefetch via {@link ComputeAdjacentPrefetchWindows}) alongside
     * monotonic request-gen + session-gen guards.
     */
    public async LoadWindow(
        startIso: string,
        endIso: string,
        options?: { readonly BypassCache?: boolean },
    ): Promise<void> {
        const session = this.sessionGen;
        const reqGen = ++this.listRequestGen;
        const reqSeq = ++this.responseSeq;
        const startMs = Date.parse(startIso);
        const endMs = Date.parse(endIso);
        const scopeKey = this.buildCurrentScopeKey();
        const hasValidBounds = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs;

        if (!options?.BypassCache && hasValidBounds) {
            const cached = this.windowCache.GetCoveredEvents(scopeKey, startMs, endMs);
            if (cached.Hit) {
                this.pendingWindow = null;
                this.applyLoadedWindowEvents(
                    startIso,
                    endIso,
                    cached.Events,
                    this.snapshot.Sources,
                    cached.IncompleteSources,
                    reqSeq,
                );
                this.scheduleAdjacentPrefetch(session, scopeKey, startMs, endMs);
                return;
            }
        }

        this.pendingWindow = { StartIso: startIso, EndIso: endIso };
        this.snapshot = { ...this.snapshot, Loading: true, Error: null };
        this.emit();

        let serviceAvailable = true;
        const fetchFromServer = async (): Promise<CalendarWindowFetchResult> => {
            const res = await ListMobileCalendarEventsFromMJ(startIso, endIso);
            serviceAvailable = res.Available;
            return {
                Success: res.Available && res.Success,
                ErrorMessage: res.Error ?? undefined,
                Events: [...res.Events],
                Sources: [...res.Sources],
                IncompleteSources: [...res.IncompleteSources],
            };
        };

        const result: CalendarWindowFetchResult = hasValidBounds
            ? await this.windowCache.GetOrFetchWindow(scopeKey, startMs, endMs, fetchFromServer, {
                  BypassCache: options?.BypassCache,
                  ShouldCacheResult: (r) =>
                      serviceAvailable &&
                      session === this.sessionGen &&
                      r.Success !== false &&
                      (!r.IncompleteSources || r.IncompleteSources.length === 0),
              })
            : await fetchFromServer();

        if (session !== this.sessionGen || reqGen !== this.listRequestGen) return;
        this.pendingWindow = null;

        if (!serviceAvailable) {
            this.snapshot = {
                ...this.snapshot,
                Available: false,
                Loaded: true,
                Loading: false,
                Error: null,
            };
            this.emit();
            return;
        }
        if (result.Success === false) {
            this.snapshot = {
                ...this.snapshot,
                Available: true,
                Loaded: true,
                Loading: false,
                Error: result.ErrorMessage ?? 'Unable to load calendar events.',
            };
            this.emit();
            return;
        }

        const mergedSources =
            result.Sources && result.Sources.length > 0 ? result.Sources : this.snapshot.Sources;
        this.applyLoadedWindowEvents(
            startIso,
            endIso,
            result.Events,
            mergedSources,
            result.IncompleteSources ?? [],
            reqSeq,
        );

        const isComplete = !result.IncompleteSources || result.IncompleteSources.length === 0;
        if (hasValidBounds && isComplete) {
            const postScopeKey = this.buildCurrentScopeKey(mergedSources);
            if (postScopeKey !== scopeKey) {
                this.windowCache.StoreWindow(postScopeKey, startMs, endMs, result.Events, []);
            }
            this.scheduleAdjacentPrefetch(session, postScopeKey, startMs, endMs);
        }
    }

    private applyLoadedWindowEvents(
        startIso: string,
        endIso: string,
        rawEvents: readonly CalendarEventModel[],
        mergedSources: readonly CalendarSourceSummary[],
        incompleteSources: readonly CalendarIncompleteSourceModel[],
        reqSeq: number,
    ): void {
        const filteredEvents = rawEvents
            .filter((e) => !this.cancelledEventKeys.has(e.ID.toLowerCase()))
            .map((evt) => {
                const key = evt.ID.toLowerCase();
                const effectiveStatus = this.recordAuthoritativeResponse(key, evt.ResponseStatus, reqSeq);
                const displayStatus = this.pendingRsvpStatusByEvent.get(key) ?? effectiveStatus;
                return displayStatus === evt.ResponseStatus ? evt : { ...evt, ResponseStatus: displayStatus };
            });
        const activeDossier = this.snapshot.ActiveDossier;
        const matchedDossierEvent = activeDossier
            ? filteredEvents.find((e) => UUIDsEqual(e.ID, activeDossier.Event.ID))
            : undefined;
        const syncedActiveDossier =
            activeDossier &&
            matchedDossierEvent &&
            matchedDossierEvent.ResponseStatus !== activeDossier.Event.ResponseStatus
                ? {
                      ...activeDossier,
                      Event: {
                          ...activeDossier.Event,
                          ResponseStatus: matchedDossierEvent.ResponseStatus,
                      },
                  }
                : activeDossier;
        const todayKey = FormatCalendarDateKey(new Date());
        const todayStartMs = ParseCalendarDateKey(todayKey).getTime();
        const windowStartMs = new Date(startIso).getTime();
        const windowEndMs = new Date(endIso).getTime();
        const coversToday =
            !Number.isNaN(windowStartMs) &&
            !Number.isNaN(windowEndMs) &&
            windowStartMs <= todayStartMs &&
            windowEndMs >= todayStartMs + 86_400_000;

        this.snapshot = {
            ...this.snapshot,
            Available: true,
            Loaded: true,
            Loading: false,
            Error: null,
            Sources: mergedSources,
            Events: filteredEvents,
            MyDayEvents: coversToday ? filteredEvents : this.snapshot.MyDayEvents,
            ActiveDossier: syncedActiveDossier,
            IncompleteSources: incompleteSources,
            LoadedWindowStartIso: startIso,
            LoadedWindowEndIso: endIso,
        };
        this.emit();
    }

    private cancelScheduledPrefetch(): void {
        if (this.prefetchTimer !== null) {
            clearTimeout(this.prefetchTimer);
            this.prefetchTimer = null;
        }
    }

    /**
     * Immediately warms adjacent windows around the currently loaded window using
     * {@link ComputeAdjacentPrefetchWindows} and {@link CalendarWindowCache.PrefetchWindow}.
     */
    public async PrefetchAdjacentForCurrentWindow(): Promise<void> {
        const startIso = this.snapshot.LoadedWindowStartIso;
        const endIso = this.snapshot.LoadedWindowEndIso;
        if (!startIso || !endIso) return;
        const startMs = Date.parse(startIso);
        const endMs = Date.parse(endIso);
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return;
        await this.executeAdjacentPrefetch(
            this.sessionGen,
            this.buildCurrentScopeKey(),
            startMs,
            endMs,
        );
    }

    private scheduleAdjacentPrefetch(
        session: number,
        scopeKey: string,
        anchorStartMs: number,
        anchorEndMs: number,
    ): void {
        this.cancelScheduledPrefetch();
        this.prefetchTimer = setTimeout(() => {
            this.prefetchTimer = null;
            if (session !== this.sessionGen) return;
            void this.executeAdjacentPrefetch(session, scopeKey, anchorStartMs, anchorEndMs);
        }, ADJACENT_PREFETCH_DEBOUNCE_MS);
    }

    private async executeAdjacentPrefetch(
        session: number,
        scopeKey: string,
        anchorStartMs: number,
        anchorEndMs: number,
    ): Promise<void> {
        const adjacent = ComputeAdjacentPrefetchWindows(
            this.snapshot.ViewMode,
            anchorStartMs,
            anchorEndMs,
        );
        await Promise.all(
            adjacent.map((win) =>
                this.windowCache.PrefetchWindow(
                    scopeKey,
                    win.StartMs,
                    win.EndMs,
                    async (): Promise<CalendarWindowFetchResult> => {
                        if (session !== this.sessionGen) {
                            return { Success: false, Events: [] };
                        }
                        const res = await ListMobileCalendarEventsFromMJ(win.StartIso, win.EndIso);
                        return {
                            Success: res.Available && res.Success,
                            ErrorMessage: res.Error ?? undefined,
                            Events: [...res.Events],
                            Sources: [...res.Sources],
                            IncompleteSources: [...res.IncompleteSources],
                        };
                    },
                    {
                        ShouldCacheResult: (r) =>
                            session === this.sessionGen &&
                            r.Success !== false &&
                            (!r.IncompleteSources || r.IncompleteSources.length === 0),
                    },
                ),
            ),
        );
    }

    /** Loads the read-only Meeting Prep Dossier with monotonic dossier-gen + session-gen guards. */
    public async LoadDossier(event: CalendarEventModel): Promise<CalendarEventDossierModel | null> {
        const session = this.sessionGen;
        const reqGen = ++this.dossierRequestGen;
        const reqSeq = ++this.responseSeq;
        this.snapshot = { ...this.snapshot, DossierLoading: true };
        this.emit();

        const res = await LoadMobileCalendarEventDossierFromMJ(
            event.AccountID,
            event.CalendarID,
            event.ExternalEventID,
        );
        if (session !== this.sessionGen || reqGen !== this.dossierRequestGen) return null;

        if (!res.Success || !res.Dossier) {
            this.snapshot = { ...this.snapshot, DossierLoading: false };
            this.emit();
            return null;
        }

        const mergedPrivate = Boolean(res.Dossier.Event.IsPrivate || event.IsPrivate);
        const safeDossier: CalendarEventDossierModel = {
            ...res.Dossier,
            Event: {
                ...res.Dossier.Event,
                IsPrivate: mergedPrivate,
                IsEditableComplete: mergedPrivate ? false : (res.Dossier.Event.IsEditableComplete ?? true),
            },
        };
        const dossierKey = safeDossier.Event.ID.toLowerCase();
        const effectiveDossierStatus = this.recordAuthoritativeResponse(
            dossierKey,
            safeDossier.Event.ResponseStatus,
            reqSeq,
        );
        const displayDossierStatus = this.pendingRsvpStatusByEvent.get(dossierKey) ?? effectiveDossierStatus;
        if (displayDossierStatus !== safeDossier.Event.ResponseStatus) {
            safeDossier.Event.ResponseStatus = displayDossierStatus;
        }
        this.snapshot = {
            ...this.snapshot,
            Events: this.snapshot.Events.map((e) =>
                UUIDsEqual(e.ID, safeDossier.Event.ID)
                    ? { ...e, ResponseStatus: safeDossier.Event.ResponseStatus }
                    : e,
            ),
            MyDayEvents: this.snapshot.MyDayEvents.map((e) =>
                UUIDsEqual(e.ID, safeDossier.Event.ID)
                    ? { ...e, ResponseStatus: safeDossier.Event.ResponseStatus }
                    : e,
            ),
            ActiveDossier: safeDossier,
            DossierLoading: false,
        };
        this.emit();
        return safeDossier;
    }

    /** Resolves a deep-linked event key even when outside the currently loaded window. */
    public async ResolveEventByKey(
        eventKey: string,
    ): Promise<{ readonly Event: CalendarEventModel | null; readonly Error: string | null }> {
        const session = this.sessionGen;
        const trimmed = eventKey.trim();
        if (!trimmed) {
            return { Event: null, Error: 'Invalid calendar event link.' };
        }

        const existing =
            this.snapshot.Events.find(
                (e) => UUIDsEqual(e.ID, trimmed) || UUIDsEqual(e.ExternalEventID, trimmed),
            ) ??
            this.snapshot.MyDayEvents.find(
                (e) => UUIDsEqual(e.ID, trimmed) || UUIDsEqual(e.ExternalEventID, trimmed),
            );
        if (existing) {
            void this.LoadDossier(existing);
            return { Event: existing, Error: null };
        }

        const parsed = parseCompositeEventKey(trimmed);
        if (!parsed) {
            return { Event: null, Error: 'Linked calendar event could not be found in this window.' };
        }

        const reqGen = ++this.dossierRequestGen;
        const reqSeq = ++this.responseSeq;
        this.snapshot = { ...this.snapshot, DossierLoading: true };
        this.emit();

        const res = await LoadMobileCalendarEventDossierFromMJ(
            parsed.AccountID,
            parsed.CalendarID,
            parsed.ExternalEventID,
        );
        if (session !== this.sessionGen || reqGen !== this.dossierRequestGen) {
            return { Event: null, Error: null };
        }
        if (!res.Success || !res.Dossier) {
            this.snapshot = { ...this.snapshot, DossierLoading: false };
            this.emit();
            return {
                Event: null,
                Error: res.Error ?? 'Linked calendar event was not found or is no longer accessible.',
            };
        }

        const evt = res.Dossier.Event;
        const safeDossier: CalendarEventDossierModel = {
            ...res.Dossier,
            Event: {
                ...evt,
                IsEditableComplete: evt.IsPrivate ? false : (evt.IsEditableComplete ?? true),
            },
        };
        const targetDate = new Date(evt.StartIso);
        const targetAnchor = Number.isNaN(targetDate.getTime())
            ? this.snapshot.AnchorDateKey
            : FormatCalendarDateKey(targetDate);

        const dossierKey = safeDossier.Event.ID.toLowerCase();
        const effectiveStatus = this.recordAuthoritativeResponse(
            dossierKey,
            safeDossier.Event.ResponseStatus,
            reqSeq,
        );
        const displayStatus = this.pendingRsvpStatusByEvent.get(dossierKey) ?? effectiveStatus;
        if (displayStatus !== safeDossier.Event.ResponseStatus) {
            safeDossier.Event.ResponseStatus = displayStatus;
        }
        this.snapshot = {
            ...this.snapshot,
            AnchorDateKey: targetAnchor,
            Events: this.snapshot.Events.map((e) =>
                UUIDsEqual(e.ID, safeDossier.Event.ID)
                    ? { ...e, ResponseStatus: safeDossier.Event.ResponseStatus }
                    : e,
            ),
            MyDayEvents: this.snapshot.MyDayEvents.map((e) =>
                UUIDsEqual(e.ID, safeDossier.Event.ID)
                    ? { ...e, ResponseStatus: safeDossier.Event.ResponseStatus }
                    : e,
            ),
            ActiveDossier: safeDossier,
            DossierLoading: false,
        };
        this.emit();

        const { StartIso, EndIso } = windowBoundsForAnchor(targetAnchor, this.snapshot.ViewMode);
        void this.LoadWindow(StartIso, EndIso);
        return { Event: safeDossier.Event, Error: null };
    }

    public ClearDossier(): void {
        this.dossierRequestGen++;
        this.snapshot = { ...this.snapshot, ActiveDossier: null, DossierLoading: false };
        this.emit();
    }

    public async CreateEvent(draft: CalendarEventDraftInput): Promise<MobileCalendarMutationResult> {
        const session = this.sessionGen;
        const res = await CreateMobileCalendarEventInMJ(draft);
        if (session !== this.sessionGen) return res;
        if (res.Success && res.Event) {
            const evtKey = res.Event.ID.toLowerCase();
            this.cancelledEventKeys.delete(evtKey);
            this.recordAuthoritativeResponse(evtKey, res.Event.ResponseStatus, ++this.responseSeq);
            this.windowCache.InvalidateEvent(this.buildCurrentScopeKey(), res.Event);
            this.reconcileMutation('create', res.Event);
        }
        return res;
    }

    public async UpdateEvent(draft: CalendarEventDraftInput): Promise<MobileCalendarMutationResult> {
        const session = this.sessionGen;
        const scopeKey = this.buildCurrentScopeKey();
        const previousEvent = draft.ExistingEventID
            ? this.snapshot.Events.find((e) => UUIDsEqual(e.ID, draft.ExistingEventID)) ??
              this.windowCache.FindEventByID(scopeKey, draft.ExistingEventID)
            : null;
        const res = await UpdateMobileCalendarEventInMJ(draft);
        if (session !== this.sessionGen) return res;
        if (res.Success && res.Event) {
            this.recordAuthoritativeResponse(
                res.Event.ID.toLowerCase(),
                res.Event.ResponseStatus,
                ++this.responseSeq,
            );
            this.windowCache.InvalidateEvent(scopeKey, res.Event, previousEvent);
            this.reconcileMutation('update', res.Event);
        }
        return res;
    }

    public async CancelEvent(
        event: CalendarEventModel,
        comment?: string,
    ): Promise<MobileCalendarMutationResult> {
        const session = this.sessionGen;
        const evtKey = event.ID.toLowerCase();
        const res = await CancelMobileCalendarEventInMJ(
            event.AccountID,
            event.CalendarID,
            event.ExternalEventID,
            comment,
        );
        if (session !== this.sessionGen) return res;
        if (res.Success) {
            this.cancelledEventKeys.add(evtKey);
            this.pendingRsvpStatusByEvent.delete(evtKey);
            this.rsvpRevisionByEvent.set(evtKey, (this.rsvpRevisionByEvent.get(evtKey) ?? 0) + 1);
            this.windowCache.InvalidateEvent(this.buildCurrentScopeKey(), event);
            this.reconcileMutation('cancel', event);
        }
        return res;
    }

    /**
     * Optimistically updates `ResponseStatus` at the field level against the latest stored event,
     * rolling back ONLY `ResponseStatus` if rejected and not superseded by a newer RSVP/cancel,
     * and discarding any late completion after `Reset()`.
     */
    public async RespondToEvent(
        event: CalendarEventModel,
        response: CalendarRsvpAction,
        comment?: string,
    ): Promise<{ readonly Success: boolean; readonly Error: string | null }> {
        const session = this.sessionGen;
        const evtKey = event.ID.toLowerCase();
        const latestBefore =
            this.snapshot.Events.find((e) => UUIDsEqual(e.ID, event.ID)) ??
            this.snapshot.MyDayEvents.find((e) => UUIDsEqual(e.ID, event.ID)) ??
            event;
        if (!this.authoritativeResponseByEvent.has(evtKey)) {
            this.authoritativeResponseByEvent.set(evtKey, latestBefore.ResponseStatus);
        }
        const nextStatus = mapRsvpActionToStatus(response);
        const rev = (this.rsvpRevisionByEvent.get(evtKey) ?? 0) + 1;
        this.rsvpRevisionByEvent.set(evtKey, rev);
        this.pendingRsvpStatusByEvent.set(evtKey, nextStatus);

        const nextErrors = { ...this.snapshot.RsvpErrorByEventID };
        delete nextErrors[evtKey];
        this.snapshot = {
            ...this.snapshot,
            PendingRsvpEventIDs: this.snapshot.PendingRsvpEventIDs.some((id) => UUIDsEqual(id, evtKey))
                ? this.snapshot.PendingRsvpEventIDs
                : [...this.snapshot.PendingRsvpEventIDs, evtKey],
            RsvpErrorByEventID: nextErrors,
        };
        this.patchRsvpStatusOnly(event.ID, nextStatus);

        const res = await RespondToMobileCalendarEventInMJ(
            event.AccountID,
            event.CalendarID,
            event.ExternalEventID,
            response,
            comment,
        );
        if (session !== this.sessionGen) return res;

        const isLatestRev = this.rsvpRevisionByEvent.get(evtKey) === rev;
        if (isLatestRev) {
            this.pendingRsvpStatusByEvent.delete(evtKey);
        }
        const remainingPending = isLatestRev
            ? this.snapshot.PendingRsvpEventIDs.filter((id) => !UUIDsEqual(id, evtKey))
            : this.snapshot.PendingRsvpEventIDs;

        if (!res.Success) {
            if (isLatestRev && !this.cancelledEventKeys.has(evtKey)) {
                const rollbackStatus = this.authoritativeResponseByEvent.get(evtKey) ?? latestBefore.ResponseStatus;
                this.patchRsvpStatusOnly(event.ID, rollbackStatus);
            }
            this.snapshot = {
                ...this.snapshot,
                PendingRsvpEventIDs: remainingPending,
                RsvpErrorByEventID: isLatestRev
                    ? {
                          ...this.snapshot.RsvpErrorByEventID,
                          [evtKey]: res.Error ?? 'Unable to send RSVP response.',
                      }
                    : this.snapshot.RsvpErrorByEventID,
            };
            this.emit();
            return res;
        }

        this.snapshot = { ...this.snapshot, PendingRsvpEventIDs: remainingPending };
        if (!this.cancelledEventKeys.has(evtKey)) {
            const prevConfirmedRev = this.lastConfirmedRsvpRevByEvent.get(evtKey) ?? 0;
            if (rev > prevConfirmedRev) {
                this.lastConfirmedRsvpRevByEvent.set(evtKey, rev);
                const confirmSeq = ++this.responseSeq;
                const confirmedStatus = this.recordAuthoritativeResponse(evtKey, nextStatus, confirmSeq);
                this.windowCache.InvalidateEvent(this.buildCurrentScopeKey(), event);
                if (isLatestRev || !this.pendingRsvpStatusByEvent.has(evtKey)) {
                    this.reconcileRsvpMutation(event.ID, confirmedStatus);
                    return res;
                }
            }
        }
        this.emit();
        return res;
    }

    private patchRsvpStatusOnly(eventID: string, status: CalendarResponseStatus): void {
        const patchList = (list: readonly CalendarEventModel[]): CalendarEventModel[] =>
            list.map((e) => (UUIDsEqual(e.ID, eventID) ? { ...e, ResponseStatus: status } : e));
        const activeDossier =
            this.snapshot.ActiveDossier && UUIDsEqual(this.snapshot.ActiveDossier.Event.ID, eventID)
                ? {
                      ...this.snapshot.ActiveDossier,
                      Event: { ...this.snapshot.ActiveDossier.Event, ResponseStatus: status },
                  }
                : this.snapshot.ActiveDossier;
        this.snapshot = {
            ...this.snapshot,
            Events: patchList(this.snapshot.Events),
            MyDayEvents: patchList(this.snapshot.MyDayEvents),
            ActiveDossier: activeDossier,
        };
        this.emit();
    }

    private reconcileRsvpMutation(eventID: string, status: CalendarResponseStatus): void {
        const pendingToReload = this.pendingWindow;
        this.pendingWindow = null;
        this.listRequestGen++;
        this.dossierRequestGen++;

        const patchExisting = (list: readonly CalendarEventModel[]): CalendarEventModel[] =>
            list.map((e) => (UUIDsEqual(e.ID, eventID) ? { ...e, ResponseStatus: status } : e));
        const activeDossier =
            this.snapshot.ActiveDossier && UUIDsEqual(this.snapshot.ActiveDossier.Event.ID, eventID)
                ? {
                      ...this.snapshot.ActiveDossier,
                      Event: { ...this.snapshot.ActiveDossier.Event, ResponseStatus: status },
                  }
                : this.snapshot.ActiveDossier;

        this.snapshot = {
            ...this.snapshot,
            Events: patchExisting(this.snapshot.Events),
            MyDayEvents: patchExisting(this.snapshot.MyDayEvents),
            ActiveDossier: activeDossier,
            DossierLoading: false,
            CalendarDataVersion: this.snapshot.CalendarDataVersion + 1,
        };
        this.emit();

        if (pendingToReload) {
            void this.LoadWindow(pendingToReload.StartIso, pendingToReload.EndIso, { BypassCache: true });
        }
    }

    private reconcileMutation(kind: 'create' | 'update' | 'cancel', event: CalendarEventModel): void {
        const pendingToReload = this.pendingWindow;
        this.pendingWindow = null;
        this.listRequestGen++;
        this.dossierRequestGen++;
        const evtKey = event.ID.toLowerCase();

        const applyTo = (list: readonly CalendarEventModel[]): readonly CalendarEventModel[] => {
            if (kind === 'cancel') return list.filter((e) => !UUIDsEqual(e.ID, event.ID));
            if (this.cancelledEventKeys.has(evtKey)) return list;
            const exists = list.some((e) => UUIDsEqual(e.ID, event.ID));
            if (exists) {
                return list.map((e) => (UUIDsEqual(e.ID, event.ID) ? event : e));
            }
            return kind === 'create' ? [...list, event] : list;
        };

        let nextDossier = this.snapshot.ActiveDossier;
        if (nextDossier && UUIDsEqual(nextDossier.Event.ID, event.ID)) {
            if (kind === 'cancel') {
                nextDossier = null;
            } else {
                const isPriv = Boolean(event.IsPrivate || nextDossier.Event.IsPrivate);
                nextDossier = {
                    ...nextDossier,
                    Event: {
                        ...event,
                        IsPrivate: isPriv,
                        IsEditableComplete: isPriv ? false : (event.IsEditableComplete ?? true),
                    },
                };
            }
        }

        this.snapshot = {
            ...this.snapshot,
            Events: applyTo(this.snapshot.Events),
            MyDayEvents: applyTo(this.snapshot.MyDayEvents),
            ActiveDossier: nextDossier,
            DossierLoading: false,
            CalendarDataVersion: this.snapshot.CalendarDataVersion + 1,
        };
        this.emit();

        if (pendingToReload) {
            void this.LoadWindow(pendingToReload.StartIso, pendingToReload.EndIso, { BypassCache: true });
        }
    }

    private emit(): void {
        for (const l of this.listeners) {
            l();
        }
    }
}

const subscribeToCalendar = (listener: StoreListener): (() => void) =>
    MobileCalendarStore.Instance.Subscribe(listener);
const getCalendarSnapshot = (): MobileCalendarStoreSnapshot =>
    MobileCalendarStore.Instance.GetSnapshot();

/** React hook subscribing to {@link MobileCalendarStore}. */
export function UseMobileCalendarStore(): MobileCalendarStoreSnapshot {
    return useSyncExternalStore(subscribeToCalendar, getCalendarSnapshot, getCalendarSnapshot);
}

/** Reactive badge hook returning count of remaining/current meetings today. */
export function UseMobileCalendarTodayCount(): number {
    const snap = UseMobileCalendarStore();
    if (!snap.Available && snap.MyDayEvents.length === 0) return 0;
    const now = new Date();
    const summary = ComputeMyDaySummary(snap.MyDayEvents, FormatCalendarDateKey(now), now);
    return summary.TotalTodayCount;
}
