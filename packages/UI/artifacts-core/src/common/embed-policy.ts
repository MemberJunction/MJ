/** Shared, serializable presentation settings. These never enable live execution. */
export type EmbedChrome = 'content-only' | 'minimal' | 'full';
export interface MediaPlayback {
    AutoplayMuted?: boolean;
    Loop?: boolean;
    ShowControls?: boolean;
}
export type SnapshotSchedule =
    | { Frequency: 'Hourly' }
    | { Frequency: 'Daily' }
    | { Frequency: 'Weekly' }
    | { Frequency: 'Custom'; IntervalMinutes: number };
export type SnapshotPolicy = { Mode: 'Frozen' } | { Mode: 'Scheduled'; Schedule: SnapshotSchedule };
export interface EmbedPresentation {
    EmbedChrome?: EmbedChrome;
    MediaPlayback?: MediaPlayback;
}
export interface EmbeddingInstanceOptions extends EmbedPresentation {
    SnapshotPolicy?: SnapshotPolicy;
    RenditionID?: string;
}

export const MIN_CUSTOM_SNAPSHOT_INTERVAL_MINUTES = 15; // Keep at least three five-minute scheduler sweeps between captures.
export const MAX_CUSTOM_SNAPSHOT_INTERVAL_MINUTES = 10080; // Match the longest built-in refresh interval, one week.

type PolicyInput = object | string | number | boolean | null | undefined;

export function IsValidEmbedChrome(value: PolicyInput): value is EmbedChrome {
    return value === 'content-only' || value === 'minimal' || value === 'full';
}

export function NormalizeEmbedChrome(value: PolicyInput, fallback: EmbedChrome = 'content-only'): EmbedChrome {
    return IsValidEmbedChrome(value) ? value : fallback;
}

/** Only a literal boolean can opt a player into autoplay or disable its controls. */
export function NormalizeMediaPlayback(value?: MediaPlayback | null): Required<MediaPlayback> {
    return { AutoplayMuted: value?.AutoplayMuted === true, Loop: value?.Loop === true, ShowControls: value?.ShowControls !== false };
}

export function ValidateSnapshotSchedule(value: PolicyInput): value is SnapshotSchedule {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !('Frequency' in value)) return false;
    if (value.Frequency === 'Custom') {
        return 'IntervalMinutes' in value && Object.keys(value).length === 2 &&
            typeof value.IntervalMinutes === 'number' && Number.isSafeInteger(value.IntervalMinutes) &&
            value.IntervalMinutes >= MIN_CUSTOM_SNAPSHOT_INTERVAL_MINUTES && value.IntervalMinutes <= MAX_CUSTOM_SNAPSHOT_INTERVAL_MINUTES;
    }
    return Object.keys(value).length === 1 &&
        (value.Frequency === 'Hourly' || value.Frequency === 'Daily' || value.Frequency === 'Weekly');
}

/** Malformed policies may never schedule work. Use the guard for strict authoring. */
export function IsValidSnapshotPolicy(value: PolicyInput): value is SnapshotPolicy {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !('Mode' in value)) return false;
    if (value.Mode === 'Frozen') return Object.keys(value).length === 1;
    return value.Mode === 'Scheduled' && 'Schedule' in value && Object.keys(value).length === 2 &&
        !!value.Schedule && typeof value.Schedule === 'object' && ValidateSnapshotSchedule(value.Schedule);
}

export function NormalizeSnapshotPolicy(value?: PolicyInput): SnapshotPolicy {
    return IsValidSnapshotPolicy(value) && value.Mode === 'Scheduled'
        ? { Mode: 'Scheduled', Schedule: { ...value.Schedule } } : { Mode: 'Frozen' };
}

/** Frozen and invalid policies have no refresh interval. */
export function ComputeSnapshotIntervalMs(value: SnapshotSchedule | SnapshotPolicy): number | null {
    const schedule = IsValidSnapshotPolicy(value) && value.Mode === 'Scheduled' ? value.Schedule : value;
    if (!ValidateSnapshotSchedule(schedule)) return null;
    const minutes = schedule.Frequency === 'Custom' ? schedule.IntervalMinutes :
        { Hourly: 60, Daily: 1440, Weekly: 10080 }[schedule.Frequency];
    return minutes * 60_000;
}

/** Copy only explicitly authored settings. Surface defaults are applied at display time. */
export function ReadEmbeddingInstanceOptions(source: EmbeddingInstanceOptions): EmbeddingInstanceOptions {
    const options: EmbeddingInstanceOptions = {};
    if (IsValidEmbedChrome(source.EmbedChrome)) options.EmbedChrome = source.EmbedChrome;
    if (source.MediaPlayback && typeof source.MediaPlayback === 'object') {
        const playback: MediaPlayback = {};
        for (const key of ['AutoplayMuted', 'Loop', 'ShowControls'] as const) {
            const flag = source.MediaPlayback[key];
            if (typeof flag === 'boolean') playback[key] = flag;
        }
        options.MediaPlayback = playback;
    }
    if (IsValidSnapshotPolicy(source.SnapshotPolicy)) options.SnapshotPolicy = NormalizeSnapshotPolicy(source.SnapshotPolicy);
    if (typeof source.RenditionID === 'string' && source.RenditionID.trim()) options.RenditionID = source.RenditionID;
    return options;
}
