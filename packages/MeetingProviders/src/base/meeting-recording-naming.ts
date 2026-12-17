import type {
    MeetingRecordingDateFormat,
    MeetingRecordingDescriptor,
    MeetingRecordingDirectoryMode,
    MeetingRecordingMediaKind,
    MeetingRecordingStorageOptions,
} from './meeting-recording-types.js';

/** Maximum sanitized length per path or file name segment (well below 255-byte filesystem/object-store limits). */
export const MAX_RECORDING_PATH_SEGMENT_LENGTH = 120;
/** Default subdirectory template when DirectoryMode resolves to 'per-meeting'. */
export const DEFAULT_PER_MEETING_SUBDIRECTORY_TEMPLATE = '{{date}}_{{title}}';
/** Default subdirectory template when DirectoryMode resolves to 'per-provider'. */
export const DEFAULT_PER_PROVIDER_SUBDIRECTORY_TEMPLATE = '{{provider}}';
/** Default subdirectory template when DirectoryMode resolves to 'per-date'. */
export const DEFAULT_PER_DATE_SUBDIRECTORY_TEMPLATE = '{{year}}/{{month}}/{{day}}';
/** Default file name stem template before extension and optional date suffixing. */
export const DEFAULT_RECORDING_FILE_NAME_TEMPLATE = '{{title}}_{{mediaType}}';

/** Context values available for token substitution when building recording storage paths. */
export interface RecordingNamingContext {
    Title?: string | null;
    Provider: string;
    MediaKind: MeetingRecordingMediaKind;
    RecordingType: string;
    FileExtension: string;
    MeetingID?: string | null;
    RecordingID: string;
    Date?: Date | string | null;
    /** 1-based position among recordings sharing the same MediaKind in this batch. */
    Index: number;
    /** Total number of recordings sharing the same MediaKind in this batch. */
    TotalOfKind: number;
}

/** Batch-level meeting metadata shared across all recordings in one sync run. */
export interface RecordingBatchNamingMetadata {
    Title?: string | null;
    Provider: string;
    MeetingID?: string | null;
    FallbackDate?: Date | string | null;
}

/** Fully resolved, path-traversal-safe storage path components for a single recording. */
export interface ResolvedRecordingPath {
    BaseDirectory: string;
    Subdirectory: string;
    DirectoryPath: string;
    FileName: string;
    FullPath: string;
}

const DEFAULT_DATE_FORMAT: MeetingRecordingDateFormat = 'YYYY-MM-DD';
const TOKEN_REGEX = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
const DATE_TOKEN_CHECK_REGEX = /\{\{\s*(date|datetime)\s*\}\}/i;
const YEAR_TOKEN_REGEX = /\{\{\s*year\s*\}\}/i;
const MONTH_TOKEN_REGEX = /\{\{\s*month\s*\}\}/i;
const DAY_TOKEN_REGEX = /\{\{\s*day\s*\}\}/i;
const DISAMBIGUATION_TOKEN_REGEX = /\{\{\s*(index|recordingId)\s*\}\}/i;
const EXT_TOKEN_REGEX = /\{\{\s*ext\s*\}\}/i;

function padTwo(value: number): string {
    return String(value).padStart(2, '0');
}

function resolveValidDate(input: Date | string | null | undefined): Date {
    if (input instanceof Date && Number.isFinite(input.getTime())) {
        return input;
    }
    if (typeof input === 'string' && input.trim().length > 0) {
        const parsed = new Date(input.trim());
        if (Number.isFinite(parsed.getTime())) {
            return parsed;
        }
    }
    return new Date();
}

/**
 * Formats a timestamp in UTC according to {@link MeetingRecordingDateFormat}.
 */
export function FormatRecordingDate(
    date: Date,
    format: MeetingRecordingDateFormat = DEFAULT_DATE_FORMAT
): string {
    const year = String(date.getUTCFullYear());
    const month = padTwo(date.getUTCMonth() + 1);
    const day = padTwo(date.getUTCDate());
    if (format === 'YYYYMMDD') {
        return `${year}${month}${day}`;
    }
    if (format === 'YYYY-MM-DD_HHmmss') {
        const hours = padTwo(date.getUTCHours());
        const minutes = padTwo(date.getUTCMinutes());
        const seconds = padTwo(date.getUTCSeconds());
        return `${year}-${month}-${day}_${hours}${minutes}${seconds}`;
    }
    return `${year}-${month}-${day}`;
}

/**
 * Sanitizes a single path segment (folder name or file name stem) so it is safe across S3,
 * Azure Blob, GCS, SharePoint, Box, Dropbox, Google Drive, and POSIX/Windows filesystems.
 *
 * Removes control/null characters, Unicode format characters, percent-encoded traversal sequences,
 * directory separators, `..` traversal sequences, and illegal filename punctuation; collapses
 * repeated whitespace/separators; and clamps length to {@link MAX_RECORDING_PATH_SEGMENT_LENGTH}.
 */
export function SanitizePathSegment(raw: string | null | undefined, fallback: string = 'recording'): string {
    if (!raw) {
        return fallback;
    }

    const cleaned = raw
        .replace(/[\x00-\x1f\x7f]/g, '')
        .replace(/\p{Cf}/gu, '')
        .replace(/%(?:2f|5c|2e|[01][0-9a-f]|7f)/gi, '_')
        .replace(/\.\.+/g, '_')
        .replace(/[/\\:*?"<>|%]+/g, '_')
        .replace(/\s+/g, '_')
        .replace(/[_-]+/g, (match) => (match.includes('-') && !match.includes('_') ? '-' : '_'))
        .replace(/^[._-]+|[._-]+$/g, '');

    if (!cleaned || cleaned === '.' || cleaned === '..') {
        return fallback;
    }

    if (cleaned.length <= MAX_RECORDING_PATH_SEGMENT_LENGTH) {
        return cleaned;
    }

    const truncated = cleaned.slice(0, MAX_RECORDING_PATH_SEGMENT_LENGTH).replace(/[._-]+$/g, '');
    return truncated || fallback;
}

/**
 * Normalizes a caller-supplied base directory into a clean relative slash-separated prefix
 * with no leading/trailing slashes, no backslashes, no null/control bytes, and no `..` traversal.
 */
export function NormalizeBaseDirectory(baseDirectory?: string | null): string {
    if (!baseDirectory || !baseDirectory.trim()) {
        return '';
    }

    const withoutControls = baseDirectory
        .replace(/[\x00-\x1f\x7f]/g, '')
        .replace(/\p{Cf}/gu, '')
        .replace(/\\+/g, '/');

    const rawSegments = withoutControls.split('/');
    const safeSegments: string[] = [];

    for (const rawSegment of rawSegments) {
        const trimmed = rawSegment.trim();
        if (!trimmed || trimmed === '.' || trimmed === '..') {
            continue;
        }
        const sanitized = SanitizePathSegment(trimmed, '');
        if (sanitized) {
            safeSegments.push(sanitized);
        }
    }

    return safeSegments.join('/');
}

/**
 * Resolves the effective {@link MeetingRecordingDirectoryMode} from storage options.
 */
export function ResolveDirectoryMode(
    options: Pick<MeetingRecordingStorageOptions, 'CreateMeetingDirectory' | 'DirectoryMode'>
): MeetingRecordingDirectoryMode {
    if (options.DirectoryMode) {
        return options.DirectoryMode;
    }
    return options.CreateMeetingDirectory === true ? 'per-meeting' : 'flat';
}

function sanitizeExtension(rawExt: string | null | undefined, mediaKind: MeetingRecordingMediaKind): string {
    const cleaned = (rawExt ?? '')
        .trim()
        .replace(/^\.+/, '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
    if (cleaned.length > 0) {
        return cleaned;
    }
    switch (mediaKind) {
        case 'audio':
            return 'm4a';
        case 'video':
            return 'mp4';
        case 'transcript':
            return 'vtt';
    }
}

function buildTokenMap(
    context: RecordingNamingContext,
    dateFormat: MeetingRecordingDateFormat
): Record<string, string> {
    const resolvedDate = resolveValidDate(context.Date);
    const year = String(resolvedDate.getUTCFullYear());
    const month = padTwo(resolvedDate.getUTCMonth() + 1);
    const day = padTwo(resolvedDate.getUTCDate());
    const formattedDate = FormatRecordingDate(resolvedDate, dateFormat);
    const formattedDateTime = FormatRecordingDate(resolvedDate, 'YYYY-MM-DD_HHmmss');
    const ext = sanitizeExtension(context.FileExtension, context.MediaKind);

    return {
        title: SanitizePathSegment(context.Title, 'meeting'),
        provider: SanitizePathSegment(context.Provider, 'meeting').toLowerCase(),
        mediaType: context.MediaKind,
        recordingType: SanitizePathSegment(context.RecordingType, context.MediaKind).toLowerCase(),
        date: formattedDate,
        datetime: formattedDateTime,
        year,
        month,
        day,
        meetingId: SanitizePathSegment(context.MeetingID, 'meeting'),
        recordingId: SanitizePathSegment(context.RecordingID, 'recording'),
        index: String(Math.max(1, Math.floor(context.Index))),
        ext,
    };
}

function renderTemplateString(template: string, tokens: Record<string, string>): string {
    return template.replace(TOKEN_REGEX, (_fullMatch, tokenName: string) => {
        if (Object.prototype.hasOwnProperty.call(tokens, tokenName)) {
            return tokens[tokenName];
        }
        const lower = tokenName.toLowerCase();
        const matchingKey = Object.keys(tokens).find((k) => k.toLowerCase() === lower);
        return matchingKey ? tokens[matchingKey] : '';
    });
}

function renderSubdirectoryPath(
    options: MeetingRecordingStorageOptions,
    tokens: Record<string, string>
): string {
    let rawTemplate: string;
    if (options.SubdirectoryTemplate && options.SubdirectoryTemplate.trim().length > 0) {
        rawTemplate = options.SubdirectoryTemplate.trim();
    } else {
        const mode = ResolveDirectoryMode(options);
        switch (mode) {
            case 'flat':
                return '';
            case 'per-meeting':
                rawTemplate = DEFAULT_PER_MEETING_SUBDIRECTORY_TEMPLATE;
                break;
            case 'per-provider':
                rawTemplate = DEFAULT_PER_PROVIDER_SUBDIRECTORY_TEMPLATE;
                break;
            case 'per-date':
                rawTemplate = DEFAULT_PER_DATE_SUBDIRECTORY_TEMPLATE;
                break;
        }
    }

    const normalizedSeparators = rawTemplate.replace(/\\+/g, '/');
    const renderedSegments: string[] = [];

    for (const rawSegment of normalizedSeparators.split('/')) {
        const trimmed = rawSegment.trim();
        if (!trimmed || trimmed === '.' || trimmed === '..') {
            continue;
        }
        const expanded = renderTemplateString(trimmed, tokens);
        const sanitized = SanitizePathSegment(expanded, '');
        if (sanitized) {
            renderedSegments.push(sanitized);
        }
    }

    return renderedSegments.join('/');
}

function selectFileNameTemplate(
    mediaKind: MeetingRecordingMediaKind,
    options: MeetingRecordingStorageOptions
): string {
    if (mediaKind === 'audio' && options.AudioFileNameTemplate?.trim()) {
        return options.AudioFileNameTemplate.trim();
    }
    if (mediaKind === 'video' && options.VideoFileNameTemplate?.trim()) {
        return options.VideoFileNameTemplate.trim();
    }
    if (mediaKind === 'transcript' && options.TranscriptFileNameTemplate?.trim()) {
        return options.TranscriptFileNameTemplate.trim();
    }
    if (options.FileNameTemplate?.trim()) {
        return options.FileNameTemplate.trim();
    }
    return DEFAULT_RECORDING_FILE_NAME_TEMPLATE;
}

function templateContainsDateToken(template: string): boolean {
    if (DATE_TOKEN_CHECK_REGEX.test(template)) {
        return true;
    }
    return YEAR_TOKEN_REGEX.test(template) && MONTH_TOKEN_REGEX.test(template) && DAY_TOKEN_REGEX.test(template);
}

function buildFileName(
    context: RecordingNamingContext,
    options: MeetingRecordingStorageOptions,
    tokens: Record<string, string>
): string {
    const template = selectFileNameTemplate(context.MediaKind, options);
    const ext = tokens.ext;
    const hasExtToken = EXT_TOKEN_REGEX.test(template);
    const extSuffix = `.${ext}`;

    // Strip any explicit `.{{ext}}` or `.ext` suffix from template before rendering stem so date/index
    // suffixes always appear BEFORE the extension.
    let stemTemplate = template;
    if (hasExtToken) {
        stemTemplate = stemTemplate.replace(/\.?\{\{\s*ext\s*\}\}\s*$/i, '');
    } else if (stemTemplate.toLowerCase().endsWith(extSuffix)) {
        stemTemplate = stemTemplate.slice(0, stemTemplate.length - extSuffix.length);
    }

    let renderedStem = SanitizePathSegment(
        renderTemplateString(stemTemplate, tokens),
        `${tokens.title}_${tokens.mediaType}`
    );

    const shouldAppendDate = options.AppendDate !== false && !templateContainsDateToken(template);
    if (shouldAppendDate) {
        renderedStem = SanitizePathSegment(`${renderedStem}_${tokens.date}`, renderedStem);
    }

    const needsIndexDisambiguation =
        context.TotalOfKind > 1 && !DISAMBIGUATION_TOKEN_REGEX.test(template);
    if (needsIndexDisambiguation) {
        renderedStem = SanitizePathSegment(`${renderedStem}_${tokens.index}`, renderedStem);
    }

    return `${renderedStem}.${ext}`;
}

/**
 * Builds a deterministic, path-traversal-safe storage path for a single meeting recording.
 */
export function BuildRecordingStoragePath(
    context: RecordingNamingContext,
    options: MeetingRecordingStorageOptions
): ResolvedRecordingPath {
    const dateFormat = options.DateFormat ?? DEFAULT_DATE_FORMAT;
    const tokens = buildTokenMap(context, dateFormat);
    const baseDirectory = NormalizeBaseDirectory(options.BaseDirectory);
    const subdirectory = renderSubdirectoryPath(options, tokens);
    const directoryPath = [baseDirectory, subdirectory].filter((part) => part.length > 0).join('/');
    const fileName = buildFileName(context, options, tokens);
    const fullPath = directoryPath ? `${directoryPath}/${fileName}` : fileName;

    return {
        BaseDirectory: baseDirectory,
        Subdirectory: subdirectory,
        DirectoryPath: directoryPath,
        FileName: fileName,
        FullPath: fullPath,
    };
}

function appendCollisionSuffix(fileName: string, suffixNumber: number): string {
    const dotIndex = fileName.lastIndexOf('.');
    if (dotIndex <= 0) {
        return SanitizePathSegment(`${fileName}_${suffixNumber}`, `recording_${suffixNumber}`);
    }
    const stem = fileName.slice(0, dotIndex);
    const ext = fileName.slice(dotIndex + 1);
    const safeStem = SanitizePathSegment(`${stem}_${suffixNumber}`, `recording_${suffixNumber}`);
    return `${safeStem}.${ext}`;
}

/**
 * Builds deterministic, collision-free storage paths for an entire batch of recordings from one
 * meeting. Computes per-media-kind index counters and guarantees unique `FullPath`s even when
 * custom templates omit `{{index}}` or `{{recordingId}}`.
 */
export function BuildRecordingStoragePathsForBatch(
    descriptors: readonly MeetingRecordingDescriptor[],
    batchMeta: RecordingBatchNamingMetadata,
    options: MeetingRecordingStorageOptions
): ResolvedRecordingPath[] {
    const totalsByKind = new Map<MeetingRecordingMediaKind, number>();
    for (const desc of descriptors) {
        totalsByKind.set(desc.MediaKind, (totalsByKind.get(desc.MediaKind) ?? 0) + 1);
    }

    const seenByKind = new Map<MeetingRecordingMediaKind, number>();
    const usedPathsLower = new Set<string>();
    const results: ResolvedRecordingPath[] = [];

    for (const desc of descriptors) {
        const index = (seenByKind.get(desc.MediaKind) ?? 0) + 1;
        seenByKind.set(desc.MediaKind, index);

        const resolved = BuildRecordingStoragePath(
            {
                Title: batchMeta.Title,
                Provider: batchMeta.Provider,
                MediaKind: desc.MediaKind,
                RecordingType: desc.RecordingType,
                FileExtension: desc.FileExtension,
                MeetingID: batchMeta.MeetingID,
                RecordingID: desc.ProviderRecordingID,
                Date: desc.RecordingStart ?? desc.RecordingEnd ?? batchMeta.FallbackDate,
                Index: index,
                TotalOfKind: totalsByKind.get(desc.MediaKind) ?? 1,
            },
            options
        );

        let finalPath = resolved;
        let suffix = 2;
        while (usedPathsLower.has(finalPath.FullPath.toLowerCase())) {
            const nextFileName = appendCollisionSuffix(resolved.FileName, suffix);
            const nextFullPath = resolved.DirectoryPath
                ? `${resolved.DirectoryPath}/${nextFileName}`
                : nextFileName;
            finalPath = {
                ...resolved,
                FileName: nextFileName,
                FullPath: nextFullPath,
            };
            suffix += 1;
        }

        usedPathsLower.add(finalPath.FullPath.toLowerCase());
        results.push(finalPath);
    }

    return results;
}
