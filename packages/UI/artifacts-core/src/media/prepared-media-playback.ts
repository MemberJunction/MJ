import type { MediaPlayback } from '../common/embed-policy.js';

/** Authorized, ephemeral player state. Never attach this to an authored block. */
export interface PreparedMediaPlayback {
    Kind: 'Image' | 'Video' | 'Audio';
    OccurrenceKey: string;
    ArtifactID: string;
    ArtifactVersionID: string;
    RenditionID?: string;
    FileID: string;
    StreamUrl: string;
    ContentType: string;
    Title?: string;
    AltText?: string;
    PosterUrl?: string;
    Playback: MediaPlayback;
}

/** Input must be authoritative type metadata. Never infer authorization from a URL, MIME, or project name. */
export function ResolveAuthorizedMediaKindFromArtifactType(
    type: string | { Name: string; DriverClass?: string | null } | null | undefined
): PreparedMediaPlayback['Kind'] | null {
    const name = (typeof type === 'string' ? type : type?.Name)?.trim().toLowerCase();
    const driver = typeof type === 'object' ? type?.DriverClass : null;
    for (const kind of ['Image', 'Video', 'Audio'] as const) {
        const plugin = kind + 'ArtifactViewerPlugin';
        if (driver && driver !== plugin) continue;
        if (name === kind.toLowerCase() || name === plugin.toLowerCase()) return kind;
    }
    return null;
}

/** Same identity as SlideBlockOccurrenceKey, including output continuations resolved by the caller. */
export function BuildPreparedMediaOccurrenceKey(slideId: string, regionId: string, blockId: string): string {
    return [slideId, regionId, blockId].join(':');
}

// Includes serialized directives, prose, and HTML attributes as well as standalone media URLs.
const credentialQuery = /(?:[?&]|&amp;)(?:token|access_token|mediaToken|sig|signature|x-amz-signature|x-goog-signature)=/i;
const urlCandidate = /[^\s<>"'\x60\\]+/g;

/** Project serializable data without mutating the source or cloning unchanged signed snapshots. */
export function StripTransientMediaUrlsFromExport<T>(value: T): T {
    if (typeof value === 'string' && credentialQuery.test(value)) {
        return value.replace(urlCandidate, part => credentialQuery.test(part) ? '' : part) as T;
    }
    if (!value || typeof value !== 'object' || value instanceof Date || ArrayBuffer.isView(value)) return value;
    let copy: T | undefined;
    for (const key in value) {
        if (!Object.hasOwn(value, key)) continue;
        const transient = key === 'StreamUrl' || key === 'PosterUrl';
        const item = value[key];
        const clean = transient ? undefined : StripTransientMediaUrlsFromExport(item);
        if (transient || clean !== item) {
            copy ??= Array.isArray(value) ? value.slice() as T : { ...value };
            if (clean === undefined) delete copy[key];
            else copy[key] = clean;
        }
    }
    return copy ?? value;
}
