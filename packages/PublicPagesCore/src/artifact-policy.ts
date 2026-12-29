import { IsForbiddenJsonKey, IsPageJsonObject } from './json.js';
import type { PageJsonObject, PageJsonPrimitive, PageJsonValue, PageSpecDiagnostic } from './types.js';

/** Structural equivalents of the artifact presentation contracts, without an MJ runtime dependency. */
export type PageEmbedChrome = 'content-only' | 'minimal' | 'full';
export type PageMediaPlayback = { AutoplayMuted?: boolean; Loop?: boolean; ShowControls?: boolean };
export type PageSnapshotSchedule = { Frequency: 'Hourly' } | { Frequency: 'Daily' } | { Frequency: 'Weekly' }
    | { Frequency: 'Custom'; IntervalMinutes: number };
export type PageSnapshotPolicy = { Mode: 'Frozen' } | { Mode: 'Scheduled'; Schedule: PageSnapshotSchedule };
export type PageArtifactAudience = 'Public' | 'Authenticated' | 'Both';

export type ArtifactEmbedProps = PageJsonObject & {
    ArtifactID: string;
    VersionID: string;
    RenditionID?: string;
    Title?: string;
    AltText?: string;
    HeightPx?: number;
    ApprovedColumns?: Record<string, string[]>;
    EmbedChrome?: PageEmbedChrome;
    MediaPlayback?: PageMediaPlayback;
} & (
    | { Audience: 'Public' | 'Both'; SnapshotPolicy?: PageSnapshotPolicy }
    | { Audience: 'Authenticated'; SnapshotPolicy?: never }
);

export type ArtifactRenderKind = 'Document' | 'Sheet' | 'Slides' | 'Image' | 'Video' | 'Audio' | 'Whiteboard' | 'Diagram';

export interface ArtifactMediaRenderSpec {
    Kind: 'Image' | 'Video' | 'Audio';
    Url: string;
    ContentType: string;
    AltText?: string;
    PosterUrl?: string;
    Playback?: PageMediaPlayback;
}

export interface ArtifactTableRenderSpec {
    Caption?: string;
    Headers: readonly string[];
    Rows: readonly (readonly PageJsonPrimitive[])[];
}

export type ArtifactDocumentSection =
    | { Kind: 'Html'; Html: string }
    | { Kind: 'Markdown'; Markdown: string }
    | { Kind: 'Table'; Table: ArtifactTableRenderSpec }
    | { Kind: 'Media'; Media: ArtifactMediaRenderSpec };

/** Coordinates are percentages of the slide, never CSS text. */
export interface ArtifactSlideRenderSpec {
    Title?: string;
    AspectRatio?: '16:9' | '4:3';
    Items: readonly (ArtifactDocumentSection & { X: number; Y: number; Width: number; Height: number })[];
}

type ArtifactContent =
    | { Kind: 'Document'; Sections: readonly ArtifactDocumentSection[] }
    | { Kind: 'Sheet'; Tables: readonly ArtifactTableRenderSpec[] }
    | { Kind: 'Slides'; Slides: readonly ArtifactSlideRenderSpec[] }
    | { Kind: 'Image' | 'Video' | 'Audio' | 'Whiteboard' | 'Diagram'; Media: ArtifactMediaRenderSpec };

/** Only the host supplies these models after verifying the signed occurrence.
 * UnverifiedSnapshot describes an embedded source warning, independently of the outer approval. */
export type ArtifactRenderModel = {
    ExplorerArtifactUrl?: string;
    VersionNumber?: number;
    BlockDigest?: string;
    Withdrawn?: boolean;
} & (
    | { Audience: 'Authenticated'; Verified: boolean }
    | (ArtifactContent & {
        Audience: 'Public' | 'Both';
        Verified: boolean;
        UnverifiedSnapshot?: boolean;
        Title?: string;
        CapturedAt?: string;
        SnapshotPolicy?: PageSnapshotPolicy;
        EmbedChrome?: PageEmbedChrome;
        MediaPlayback?: PageMediaPlayback;
    })
);

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const propKeys = new Set(['ArtifactID', 'VersionID', 'RenditionID', 'Audience', 'Title', 'AltText', 'HeightPx',
    'ApprovedColumns', 'EmbedChrome', 'MediaPlayback', 'SnapshotPolicy']);
const playbackKeys = new Set(['AutoplayMuted', 'Loop', 'ShowControls']);

/** Shared by the publication disclosure and the HTTP response writer. Browser freshness remains zero. */
export function GetArtifactPageCacheWindow(ttl?: number | null): { FreshSeconds: number; StaleSeconds: number } {
    if (!ttl || !Number.isFinite(ttl) || ttl <= 0) return { FreshSeconds: 0, StaleSeconds: 0 };
    // At most one five-minute sweep of freshness, then one fifth of that time (up to one minute)
    // for a shared cache to revalidate. A positive subsecond TTL requests the minimum full second.
    const fresh = Math.min(300, Math.max(1, Math.floor(ttl)));
    return { FreshSeconds: fresh, StaleSeconds: Math.min(60, Math.floor(fresh / 5)) };
}

function validSchedule(input: PageJsonValue): input is PageSnapshotSchedule {
    if (!IsPageJsonObject(input)) return false;
    const { Frequency, IntervalMinutes } = input;
    if (Frequency === 'Custom') {
        return Object.keys(input).length === 2 && typeof IntervalMinutes === 'number' &&
            Number.isSafeInteger(IntervalMinutes) && IntervalMinutes >= 15 && IntervalMinutes <= 10080;
    }
    return Object.keys(input).length === 1 && (Frequency === 'Hourly' || Frequency === 'Daily' || Frequency === 'Weekly');
}

function validPolicy(value: PageJsonValue): value is PageSnapshotPolicy {
    if (!IsPageJsonObject(value)) return false;
    const count = Object.keys(value).length;
    return value.Mode === 'Frozen' ? count === 1 :
        value.Mode === 'Scheduled' && count === 2 && validSchedule(value.Schedule);
}

function validColumns(value: PageJsonValue): boolean {
    return IsPageJsonObject(value) && Object.entries(value).every(([path, columns]) =>
        path.trim() && !IsForbiddenJsonKey(path) && Array.isArray(columns) &&
        columns.every(column => typeof column === 'string' && column.trim().length > 0));
}

/** Validate raw props before generic sanitization could erase an invalid mode or a supplied authority. */
export function ValidateArtifactEmbedProps(input: PageJsonValue | undefined, path = 'Props'): PageSpecDiagnostic[] {
    const errors: PageSpecDiagnostic[] = [];
    const reject = (key: string, message: string) => errors.push({
        Severity: 'error', Code: 'ARTIFACT_EMBED_INVALID', Path: key ? path + '.' + key : path, Message: message
    });
    if (!IsPageJsonObject(input)) {
        reject('', 'Artifact embed props must be an object.');
        return errors;
    }
    for (const key of Object.keys(input)) if (!propKeys.has(key)) reject(key, 'Unsupported artifact embed property.');
    for (const key of ['ArtifactID', 'VersionID', 'RenditionID']) {
        if (key === 'RenditionID' && !(key in input)) continue;
        const id = input[key];
        if (typeof id !== 'string' || !uuid.test(id)) reject(key, 'Expected a pinned UUID.');
    }
    const { Audience, SnapshotPolicy, EmbedChrome, MediaPlayback, HeightPx } = input;
    if (Audience !== 'Public' && Audience !== 'Both' && Audience !== 'Authenticated') reject('Audience', 'Invalid audience.');
    if ('SnapshotPolicy' in input && (Audience === 'Authenticated' || !validPolicy(SnapshotPolicy))) {
        reject('SnapshotPolicy', 'Only public snapshots permit Frozen or Scheduled delivery with a valid schedule.');
    }
    if ('EmbedChrome' in input && EmbedChrome !== 'content-only' && EmbedChrome !== 'minimal' && EmbedChrome !== 'full') {
        reject('EmbedChrome', 'Invalid presentation chrome.');
    }
    if ('MediaPlayback' in input && (!IsPageJsonObject(MediaPlayback) ||
        Object.entries(MediaPlayback).some(([key, flag]) => !playbackKeys.has(key) || typeof flag !== 'boolean'))) {
        reject('MediaPlayback', 'Expected boolean playback settings.');
    }
    if ('HeightPx' in input && (typeof HeightPx !== 'number' || !Number.isSafeInteger(HeightPx) || HeightPx <= 0)) reject('HeightPx', 'Expected a positive height.');
    if ('ApprovedColumns' in input && !validColumns(input.ApprovedColumns)) reject('ApprovedColumns', 'Expected a map of column lists.');
    for (const key of ['Title', 'AltText']) if (key in input && typeof input[key] !== 'string') reject(key, 'Expected plain text.');
    return errors;
}

/** Invalid security-sensitive input produces no binding. Never silently downgrade a bad policy to Frozen. */
export function SanitizeArtifactEmbedProps(input: PageJsonValue | undefined): ArtifactEmbedProps | null {
    if (!IsPageJsonObject(input) || ValidateArtifactEmbedProps(input).length) return null;
    // Validated the complete discriminated union above. Rebuild nested values to detach caller-owned references.
    const props = input as ArtifactEmbedProps;
    const ids = { ArtifactID: props.ArtifactID, VersionID: props.VersionID, ...(props.RenditionID ? { RenditionID: props.RenditionID } : {}) };
    if (props.Audience === 'Authenticated') return { ...ids, Audience: 'Authenticated' };
    const clean: ArtifactEmbedProps = {
        ...ids, Audience: props.Audience, EmbedChrome: props.EmbedChrome ?? 'content-only',
        SnapshotPolicy: props.SnapshotPolicy?.Mode === 'Scheduled'
            ? { Mode: 'Scheduled', Schedule: { ...props.SnapshotPolicy.Schedule } } : { Mode: 'Frozen' }
    };
    if (props.Title !== undefined) clean.Title = props.Title;
    if (props.AltText !== undefined) clean.AltText = props.AltText;
    if (props.HeightPx !== undefined) clean.HeightPx = props.HeightPx;
    if (props.MediaPlayback) clean.MediaPlayback = { ...props.MediaPlayback };
    if (props.ApprovedColumns) {
        clean.ApprovedColumns = Object.fromEntries(Object.entries(props.ApprovedColumns).map(([key, columns]) => [key, [...columns]]));
    }
    return clean;
}

/** Canonical JSON for server-side signing. Array order is significant, object insertion order is not. */
export function BuildArtifactEmbedBlockDigest(input: PageJsonObject): string {
    const props = SanitizeArtifactEmbedProps(input);
    if (!props) throw new Error('Cannot digest an invalid artifact embed.');
    return JSON.stringify(props, (_key: string, value: PageJsonValue) =>
        IsPageJsonObject(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}
