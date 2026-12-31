/**
 * @fileoverview Mobile Inbox & Calendar user-preference persistence backed strictly by
 * `UserInfoEngine.Instance` (`MJ: User Settings` under canonical `INBOX_USER_SETTINGS_KEY`)
 * and shared L0 `ParseInboxUserSettings` / `SerializeInboxUserSettings` from
 * `@memberjunction/inbox-core`.
 *
 * Guarantees seamless cross-device sync with MJ Explorer without touching `AsyncStorage`
 * or `localStorage`, and performs lossless read-modify-write merges so desktop-only
 * layout/triage/sending settings are never overwritten by mobile preference updates.
 */

import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    INBOX_USER_SETTINGS_KEY,
    ParseInboxUserSettings,
    SerializeInboxUserSettings,
    type CalendarMode,
    type InboxDensity,
    type InboxUserSettings,
    type InboxViewKey,
} from '@memberjunction/inbox-core';

/**
 * Canonical default calendar view mode shared across MobileApp and L0 `ParseInboxUserSettings`
 * (`@memberjunction/inbox-core`).
 */
export const DEFAULT_MOBILE_CALENDAR_VIEW_MODE: CalendarMode = 'week';

/** Subset of unified {@link InboxUserSettings} surfaced and updated on MobileApp. */
export interface MobileInboxCalendarPrefs {
    readonly UnreadOnly: boolean;
    readonly HasAttachmentsOnly: boolean;
    readonly Density: InboxDensity;
    readonly ActiveView: InboxViewKey;
    readonly CalendarViewMode: CalendarMode;
    readonly HiddenCalendarSourceIDs: readonly string[];
    readonly SchedulingOpen: boolean;
}

interface UserSettingsWriterState {
    PendingPatch: Partial<MobileInboxCalendarPrefs> | null;
    Queue: Promise<void>;
    Gen: number;
}

const writerStateByUser = new Map<string, UserSettingsWriterState>();

function getOrCreateWriterState(userId: string): UserSettingsWriterState {
    const key = NormalizeUUID(userId);
    let state = writerStateByUser.get(key);
    if (!state) {
        state = { PendingPatch: null, Queue: Promise.resolve(), Gen: 0 };
        writerStateByUser.set(key, state);
    }
    return state;
}

/**
 * Invalidates and clears any queued mobile settings patches (e.g. on sign-out, user switch,
 * or test teardown) so writes never bleed across users.
 */
export function ResetMobileInboxUserSettingsWriter(): void {
    for (const state of writerStateByUser.values()) {
        state.Gen += 1;
        state.PendingPatch = null;
    }
    writerStateByUser.clear();
}

function resolveProvider(provider?: IMetadataProvider): IMetadataProvider | null {
    return provider ?? Metadata.Provider ?? null;
}

function resolveCurrentUser(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): UserInfo | null {
    if (contextUser?.ID) return contextUser;
    const md = resolveProvider(provider);
    const user = md?.CurrentUser;
    return user?.ID ? user : null;
}

function resolveUserInfoEngine(provider?: IMetadataProvider): UserInfoEngine | null {
    try {
        if (provider) {
            return UserInfoEngine.GetProviderInstance(provider, UserInfoEngine) as UserInfoEngine;
        }
        return UserInfoEngine.Instance;
    } catch {
        return null;
    }
}

function hasEngineUserMismatch(engine: UserInfoEngine, userId: string | null | undefined): boolean {
    const loadedUserId = engine.LoadedForUserId;
    return Boolean(userId && loadedUserId && !UUIDsEqual(loadedUserId, userId));
}

function canConfigureEngine(provider: IMetadataProvider | null): boolean {
    if (!provider || typeof provider !== 'object') return false;
    const candidate = provider as Partial<{ RunViews: unknown }>;
    return typeof candidate.RunViews === 'function';
}

async function ensureUserInfoEngineReady(
    engine: UserInfoEngine,
    provider: IMetadataProvider | null,
    user: UserInfo,
): Promise<boolean> {
    const mismatch = hasEngineUserMismatch(engine, user.ID);
    const needsConfig =
        !engine.Loaded ||
        mismatch ||
        (provider?.ProviderType === 'Network' && canConfigureEngine(provider));
    if (!needsConfig) {
        return !mismatch;
    }
    if (!canConfigureEngine(provider) || !provider) {
        return !mismatch;
    }
    try {
        await engine.Config(mismatch, user, provider);
    } catch {
        return !hasEngineUserMismatch(engine, user.ID);
    }
    return !hasEngineUserMismatch(engine, user.ID);
}

/** Projects canonical L0 {@link InboxUserSettings} into the Mobile preference view model. */
export function ExtractMobileInboxCalendarPrefs(
    settings: InboxUserSettings,
): MobileInboxCalendarPrefs {
    return {
        UnreadOnly: Boolean(settings.Stream?.UnreadOnly),
        HasAttachmentsOnly: Boolean(settings.Stream?.HasAttachmentsOnly),
        Density: settings.Layout?.Density === 'compact' ? 'compact' : 'comfortable',
        ActiveView: settings.Stream?.ActiveView ?? 'inbox',
        CalendarViewMode:
            settings.Calendar?.ViewMode ??
            settings.Layout?.CalendarViewMode ??
            DEFAULT_MOBILE_CALENDAR_VIEW_MODE,
        HiddenCalendarSourceIDs: [...(settings.Calendar?.HiddenCalendarSourceIDs ?? [])],
        SchedulingOpen: Boolean(settings.Calendar?.SchedulingOpen),
    };
}

/**
 * Losslessly merges a partial mobile preference update into an existing {@link InboxUserSettings}
 * snapshot, preserving every Web Explorer section (layout widths, triage steering, sending,
 * sync, reading, privacy) untouched.
 */
export function MergeMobileInboxCalendarPrefs(
    base: InboxUserSettings,
    patch: Partial<MobileInboxCalendarPrefs>,
): InboxUserSettings {
    const nextCalendarViewMode: CalendarMode =
        patch.CalendarViewMode ??
        base.Calendar?.ViewMode ??
        base.Layout?.CalendarViewMode ??
        DEFAULT_MOBILE_CALENDAR_VIEW_MODE;
    const nextHiddenSourceIds =
        patch.HiddenCalendarSourceIDs !== undefined
            ? [...patch.HiddenCalendarSourceIDs]
            : [...(base.Calendar?.HiddenCalendarSourceIDs ?? [])];
    const nextSchedulingOpen =
        patch.SchedulingOpen !== undefined
            ? patch.SchedulingOpen
            : Boolean(base.Calendar?.SchedulingOpen);

    return {
        ...base,
        Version: 1,
        Layout: {
            ...base.Layout,
            Density: patch.Density ?? base.Layout.Density,
            CalendarViewMode: nextCalendarViewMode,
        },
        Stream: {
            ...base.Stream,
            UnreadOnly: patch.UnreadOnly ?? base.Stream.UnreadOnly,
            HasAttachmentsOnly: patch.HasAttachmentsOnly ?? base.Stream.HasAttachmentsOnly,
            ActiveView: patch.ActiveView ?? base.Stream.ActiveView,
        },
        Calendar: {
            ...base.Calendar,
            ViewMode: nextCalendarViewMode,
            HiddenCalendarSourceIDs: nextHiddenSourceIds,
            SchedulingOpen: nextSchedulingOpen,
        },
    };
}

/**
 * Loads normalized {@link InboxUserSettings} for the signed-in user from `UserInfoEngine.Instance`
 * (`INBOX_USER_SETTINGS_KEY`). Returns defaults safely when signed out or unavailable.
 */
export async function LoadMobileInboxUserSettings(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<InboxUserSettings> {
    const md = resolveProvider(provider);
    const user = resolveCurrentUser(md ?? undefined, contextUser);
    if (!user) {
        return ParseInboxUserSettings(null);
    }
    const engine = resolveUserInfoEngine(provider);
    if (!engine) {
        return ParseInboxUserSettings(null);
    }
    const ready = await ensureUserInfoEngineReady(engine, md, user);
    if (!ready) {
        return ParseInboxUserSettings(null);
    }
    const raw = engine.GetSetting(INBOX_USER_SETTINGS_KEY, user);
    const parsed = ParseInboxUserSettings(raw);
    const pending = writerStateByUser.get(NormalizeUUID(user.ID))?.PendingPatch;
    return pending ? MergeMobileInboxCalendarPrefs(parsed, pending) : parsed;
}

/**
 * Queues a partial mobile Inbox/Calendar preference patch through a per-user single-writer
 * queue and persists via `UserInfoEngine.SetSettingDebounced`, coalescing rapid UI toggles
 * so concurrent first-time saves can never create duplicate `MJ: User Settings` rows.
 */
export function QueueMobileInboxUserSettingsPatch(
    patch: Partial<MobileInboxCalendarPrefs>,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<InboxUserSettings | null> {
    const md = resolveProvider(provider);
    const user = resolveCurrentUser(md ?? undefined, contextUser);
    if (!user) {
        return Promise.resolve(null);
    }
    const state = getOrCreateWriterState(user.ID);
    const gen = state.Gen;
    state.PendingPatch = state.PendingPatch
        ? { ...state.PendingPatch, ...patch }
        : { ...patch };

    const task = state.Queue.then(async (): Promise<InboxUserSettings | null> => {
        if (state.Gen !== gen || !state.PendingPatch) {
            return null;
        }
        const engine = resolveUserInfoEngine(provider);
        if (!engine) {
            return null;
        }
        const ready = await ensureUserInfoEngineReady(engine, md, user);
        if (!ready || state.Gen !== gen) {
            return null;
        }
        // Drain after `ensureUserInfoEngineReady` so rapid toggles arriving while the
        // engine warms up coalesce into one single merged write.
        const drained = state.PendingPatch;
        if (!drained) {
            return null;
        }
        state.PendingPatch = null;
        try {
            const rawBase = engine.GetSetting(INBOX_USER_SETTINGS_KEY, user);
            const base = ParseInboxUserSettings(rawBase);
            const merged = MergeMobileInboxCalendarPrefs(base, drained);
            const serialized = SerializeInboxUserSettings(merged);
            if (typeof engine.SetSettingDebounced === 'function') {
                engine.SetSettingDebounced(INBOX_USER_SETTINGS_KEY, serialized, user);
                return ParseInboxUserSettings(serialized);
            }
            const saved = await engine.SetSetting(INBOX_USER_SETTINGS_KEY, serialized, user);
            return saved ? ParseInboxUserSettings(serialized) : null;
        } catch {
            return null;
        }
    });
    state.Queue = task.then(
        () => undefined,
        () => undefined,
    );
    return task;
}

/**
 * Flushes any queued single-writer preference patches and `UserInfoEngine` debounced writes
 * so pending toggles are durably persisted before sign-out or app backgrounding.
 */
export async function FlushMobileInboxUserSettings(
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<void> {
    const md = resolveProvider(provider);
    const user = resolveCurrentUser(md ?? undefined, contextUser);
    if (user) {
        const state = writerStateByUser.get(NormalizeUUID(user.ID));
        if (state) {
            await state.Queue;
        }
    }
    const engine = resolveUserInfoEngine(provider);
    if (engine && typeof engine.FlushPendingSettings === 'function') {
        await engine.FlushPendingSettings();
    }
}

/**
 * Persists a partial mobile Inbox/Calendar preference patch immediately into `MJ: User Settings`
 * (`INBOX_USER_SETTINGS_KEY`) via `UserInfoEngine.Instance`, serialized through the per-user
 * single-writer queue so concurrent first-time saves never create duplicate rows and all
 * existing Web Explorer fields are preserved losslessly.
 */
export function SaveMobileInboxUserSettingsPatch(
    patch: Partial<MobileInboxCalendarPrefs>,
    provider?: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<InboxUserSettings | null> {
    const md = resolveProvider(provider);
    const user = resolveCurrentUser(md ?? undefined, contextUser);
    if (!user) {
        return Promise.resolve(null);
    }
    const state = getOrCreateWriterState(user.ID);
    const gen = state.Gen;

    const task = state.Queue.then(async (): Promise<InboxUserSettings | null> => {
        if (state.Gen !== gen) {
            return null;
        }
        const engine = resolveUserInfoEngine(provider);
        if (!engine) {
            return null;
        }
        const ready = await ensureUserInfoEngineReady(engine, md, user);
        if (!ready || state.Gen !== gen) {
            return null;
        }
        // Flush any earlier debounced write on the engine first so its timer cannot later
        // overwrite this immediate save with a stale snapshot.
        if (engine.HasPendingSettings && typeof engine.FlushPendingSettings === 'function') {
            await engine.FlushPendingSettings();
            if (state.Gen !== gen) {
                return null;
            }
        }
        const queued = state.PendingPatch;
        state.PendingPatch = null;
        const effectivePatch: Partial<MobileInboxCalendarPrefs> = queued
            ? { ...queued, ...patch }
            : patch;
        try {
            const rawBase = engine.GetSetting(INBOX_USER_SETTINGS_KEY, user);
            const base = ParseInboxUserSettings(rawBase);
            const merged = MergeMobileInboxCalendarPrefs(base, effectivePatch);
            const serialized = SerializeInboxUserSettings(merged);
            const saved = await engine.SetSetting(INBOX_USER_SETTINGS_KEY, serialized, user);
            return saved ? ParseInboxUserSettings(serialized) : null;
        } catch {
            return null;
        }
    });
    state.Queue = task.then(
        () => undefined,
        () => undefined,
    );
    return task;
}
