import { IsPageJsonObject, PageJsonObject, PageMediaPlayback, PageSnapshotPolicy, PageSnapshotSchedule } from '@memberjunction/public-pages-core';

export const CUSTOM_MINUTES_MIN = 15; // Shortest interval accepted by the snapshot validator.
export const CUSTOM_MINUTES_MAX = 10_080; // Seven days in minutes, the scheduler's upper bound.

/** Strip approvals and presentation metadata that belong to the previous source. */
export function ChangeArtifactSource(props: PageJsonObject, artifactID: string): PageJsonObject {
    const next: PageJsonObject = { ArtifactID: artifactID, VersionID: '', Audience: props.Audience, EmbedChrome: props.EmbedChrome ?? 'content-only' };
    if (props.Audience !== 'Authenticated' && props.SnapshotPolicy) next.SnapshotPolicy = props.SnapshotPolicy;
    return next;
}

export function ChangeArtifactVersion(props: PageJsonObject, versionID: string): PageJsonObject {
    const next: PageJsonObject = { ...props, VersionID: versionID };
    delete next.RenditionID;
    delete next.ApprovedColumns;
    return next;
}

export function ChangeArtifactAudience(props: PageJsonObject, audience: string): PageJsonObject {
    if (audience === 'Authenticated') {
        return { ArtifactID: props.ArtifactID, VersionID: props.VersionID, Audience: audience };
    }
    if (audience !== 'Public' && audience !== 'Both') return props;
    return { ...props, Audience: audience, SnapshotPolicy: props.SnapshotPolicy ?? { Mode: 'Frozen' }, EmbedChrome: props.EmbedChrome ?? 'content-only' };
}

/** Only display defaults. Keep malformed source values intact so validation blocks publication. */
export function ReadArtifactPolicy(props: PageJsonObject): PageSnapshotPolicy {
    const policy = props.SnapshotPolicy;
    if (!IsPageJsonObject(policy) || policy.Mode !== 'Scheduled' || !IsPageJsonObject(policy.Schedule)) return { Mode: 'Frozen' };
    return ScheduledPolicy(policy.Schedule.Frequency, policy.Schedule.IntervalMinutes);
}

export function ScheduledPolicy(frequency: PageJsonObject[string], minutes?: PageJsonObject[string]): PageSnapshotPolicy {
    let schedule: PageSnapshotSchedule;
    if (frequency === 'Custom') {
        // Start with the same cadence as Hourly. Out-of-bounds edits must fail validation, never silently change the schedule.
        schedule = { Frequency: frequency, IntervalMinutes: typeof minutes === 'number' ? minutes : 60 };
    } else {
        schedule = { Frequency: frequency === 'Weekly' || frequency === 'Daily' ? frequency : 'Hourly' };
    }
    return { Mode: 'Scheduled', Schedule: schedule };
}

export function ReadPlayback(props: PageJsonObject): PageMediaPlayback {
    const settings = IsPageJsonObject(props.MediaPlayback) ? props.MediaPlayback : {};
    return { AutoplayMuted: settings.AutoplayMuted === true, Loop: settings.Loop === true, ShowControls: settings.ShowControls !== false };
}
