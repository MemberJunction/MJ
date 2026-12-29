import type { ResolvedCredentialMode } from './meeting-provider-credentials.js';

/** Media selection controlling which recording tracks to download into MJStorage. */
export type MeetingRecordingMediaSelection = 'none' | 'audio' | 'video' | 'both';

/** Normalized media category for an individual meeting recording artifact. */
export type MeetingRecordingMediaKind = 'audio' | 'video' | 'transcript';

/** Built-in directory layout strategy for synced meeting recordings. */
export type MeetingRecordingDirectoryMode = 'flat' | 'per-meeting' | 'per-provider' | 'per-date';

/** Supported UTC date formatting tokens for directory and file naming templates. */
export type MeetingRecordingDateFormat = 'YYYY-MM-DD' | 'YYYYMMDD' | 'YYYY-MM-DD_HHmmss';

/** Default safety cap (500 MiB) per recording download when MaxFileSizeBytes is unset, preventing runaway streams from OOMing Node. */
export const DEFAULT_MAX_RECORDING_FILE_SIZE_BYTES = 500 * 1024 * 1024;
/** Hard upper bound (2 GiB) per recording download matching single-Buffer memory safety ceilings. */
export const HARD_MAX_RECORDING_FILE_SIZE_BYTES = 2 * 1024 * 1024 * 1024;

/**
 * Strongly-typed JSON shape persisted in `MJ: Meeting Provider Accounts.Configuration`.
 * Supplies account-level defaults merged beneath explicit per-call `MeetingRecordingStorageOptions`.
 */
export interface MeetingProviderAccountConfiguration {
    DefaultMediaSelection?: MeetingRecordingMediaSelection;
    CreateMeetingDirectory?: boolean;
    DirectoryMode?: MeetingRecordingDirectoryMode;
    SubdirectoryTemplate?: string;
    FileNameTemplate?: string;
    AudioFileNameTemplate?: string;
    VideoFileNameTemplate?: string;
    TranscriptFileNameTemplate?: string;
    AppendDate?: boolean;
    DateFormat?: MeetingRecordingDateFormat;
    RegisterMJFile?: boolean;
    SkipExisting?: boolean;
    MaxFileSizeBytes?: number;
}

/**
 * Provider-agnostic descriptor for a single downloadable meeting recording file returned by
 * `BaseTranscriptSource.FetchRecordingCatalog`.
 */
export interface MeetingRecordingDescriptor {
    ProviderRecordingID: string;
    MediaKind: MeetingRecordingMediaKind;
    RecordingType: string;
    FileExtension: string;
    MimeType: string;
    SizeBytes?: number;
    DownloadUrl: string;
    RecordingStart?: string;
    RecordingEnd?: string;
    DurationMs?: number;
    ProviderMetadata?: Record<string, string | number | boolean | null>;
}

/**
 * Downloaded binary media payload returned by `BaseTranscriptSource.DownloadRecordingContent`.
 */
export interface DownloadedRecordingContent {
    Buffer: Buffer;
    MimeType: string;
    SizeBytes: number;
}

/**
 * Configuration for pulling meeting recordings into an MJStorage account with rich
 * directory hierarchy, custom file naming, deduplication, and optional `MJ: Files` registration.
 */
export interface MeetingRecordingStorageOptions {
    /** Which media tracks to pull (`'none'` disables recording sync). */
    MediaSelection: MeetingRecordingMediaSelection;
    /** Target `MJ: File Storage Accounts.ID` (falls back to `MeetingProviderAccount.DefaultStorageAccountID` when omitted). */
    StorageAccountID?: string;
    /** Target `MJ: File Storage Accounts.Name` (case-insensitive lookup via `FileStorageEngine`). */
    StorageAccountName?: string;
    /** Base folder prefix inside the storage account (falls back to `MeetingProviderAccount.DefaultBaseDirectory`). */
    BaseDirectory?: string;
    /** Shorthand for `DirectoryMode: 'per-meeting'` when `DirectoryMode` is not explicitly set. */
    CreateMeetingDirectory?: boolean;
    /** Directory organization mode (`'flat'`, `'per-meeting'`, `'per-provider'`, or `'per-date'`). */
    DirectoryMode?: MeetingRecordingDirectoryMode;
    /** Custom subdirectory template supporting naming tokens (e.g. `{{provider}}/{{year}}/{{month}}/{{title}}`). */
    SubdirectoryTemplate?: string;
    /** Default file name template (e.g. `{{title}}_{{mediaType}}`). */
    FileNameTemplate?: string;
    /** Per-media override template for audio files. */
    AudioFileNameTemplate?: string;
    /** Per-media override template for video files. */
    VideoFileNameTemplate?: string;
    /** Per-media override template for archived transcript files. */
    TranscriptFileNameTemplate?: string;
    /** When true (default), appends `_{{date}}` if the resolved file name template has no date token. */
    AppendDate?: boolean;
    /** Date format used for `{{date}}` token expansion (default `'YYYY-MM-DD'`). */
    DateFormat?: MeetingRecordingDateFormat;
    /** When true (default), registers an `MJ: Files` row referencing the uploaded storage object. */
    RegisterMJFile?: boolean;
    /** When true (default), skips uploading if `driver.ObjectExists(path)` already returns true. */
    SkipExisting?: boolean;
    /** Maximum permitted recording size in bytes (defaults to 500 MiB, hard-capped at 2 GiB). */
    MaxFileSizeBytes?: number;
}

/** Details of one recording successfully uploaded into MJStorage. */
export interface SyncedMeetingRecordingItem {
    ProviderRecordingID: string;
    MediaKind: MeetingRecordingMediaKind;
    RecordingType: string;
    StoragePath: string;
    FileName: string;
    MimeType: string;
    SizeBytes: number;
    MJFileID?: string | null;
    RecordingStart?: string;
    RecordingEnd?: string;
    DurationMs?: number;
}

/** Details of one recording intentionally skipped during sync. */
export interface SkippedMeetingRecordingItem {
    ProviderRecordingID: string;
    MediaKind: MeetingRecordingMediaKind;
    RecordingType: string;
    StoragePath: string;
    Reason: 'AlreadyExists' | 'FilteredOut';
}

/** Details of one recording that failed to download, upload, or register. */
export interface FailedMeetingRecordingItem {
    ProviderRecordingID: string;
    MediaKind: MeetingRecordingMediaKind;
    RecordingType: string;
    StoragePath?: string;
    ErrorMessage: string;
}

/** Aggregate status for a meeting recording sync run. */
export type MeetingRecordingSyncStatus =
    | 'Synced'
    | 'PartialSuccess'
    | 'NoMatchingRecordings'
    | 'NotReady'
    | 'NotConfigured'
    | 'UnsupportedProvider'
    | 'Skipped';

/** Rich summary returned by `MeetingRecordingSyncService.SyncRecordings`. */
export interface MeetingRecordingSyncResult {
    Status: MeetingRecordingSyncStatus;
    MeetingProviderID: string | null;
    MeetingProviderAccountID?: string | null;
    CredentialMode: ResolvedCredentialMode | 'LocalFile' | null;
    StorageAccountID: string | null;
    StorageAccountName?: string | null;
    BaseDirectory: string;
    Synced: SyncedMeetingRecordingItem[];
    Skipped: SkippedMeetingRecordingItem[];
    Failed: FailedMeetingRecordingItem[];
    TotalBytesUploaded: number;
    Message: string;
}

/** Parses a string into a valid {@link MeetingRecordingMediaSelection} or returns `null`. */
export function ParseMeetingRecordingMediaSelection(
    raw: string | null | undefined
): MeetingRecordingMediaSelection | null {
    const normalized = raw?.trim().toLowerCase();
    if (normalized === 'none' || normalized === 'audio' || normalized === 'video' || normalized === 'both') {
        return normalized;
    }
    return null;
}

/** Parses a string into a valid {@link MeetingRecordingDirectoryMode} or returns `null`. */
export function ParseMeetingRecordingDirectoryMode(
    raw: string | null | undefined
): MeetingRecordingDirectoryMode | null {
    const normalized = raw?.trim().toLowerCase();
    if (
        normalized === 'flat' ||
        normalized === 'per-meeting' ||
        normalized === 'per-provider' ||
        normalized === 'per-date'
    ) {
        return normalized;
    }
    return null;
}

/** Parses a string into a valid {@link MeetingRecordingDateFormat} or returns `null`. */
export function ParseMeetingRecordingDateFormat(
    raw: string | null | undefined
): MeetingRecordingDateFormat | null {
    const trimmed = raw?.trim();
    if (trimmed === 'YYYY-MM-DD' || trimmed === 'YYYYMMDD' || trimmed === 'YYYY-MM-DD_HHmmss') {
        return trimmed;
    }
    return null;
}

/** Evaluates whether a recording's {@link MeetingRecordingMediaKind} matches the caller's selection. */
export function MatchesMediaSelection(
    mediaKind: MeetingRecordingMediaKind,
    selection: MeetingRecordingMediaSelection
): boolean {
    switch (selection) {
        case 'none':
            return false;
        case 'audio':
            return mediaKind === 'audio';
        case 'video':
            return mediaKind === 'video';
        case 'both':
            return mediaKind === 'audio' || mediaKind === 'video';
    }
}
