import type { RunActionParams } from '@memberjunction/actions-base';
import {
    ParseMeetingRecordingDateFormat,
    ParseMeetingRecordingDirectoryMode,
    ParseMeetingRecordingMediaSelection,
    type MeetingRecordingMediaSelection,
    type MeetingRecordingStorageOptions,
} from '@memberjunction/meeting-providers';

/** Parsed and validated recording storage options extracted from action parameters. */
export interface ParsedRecordingActionOptions {
    Options?: MeetingRecordingStorageOptions;
    ValidationError?: string;
}

/** Reads a trimmed optional string parameter by case-insensitive name. */
export function ReadOptionalMeetingStringParam(params: RunActionParams, name: string): string | null {
    const match = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (!match || match.Value === null || match.Value === undefined) {
        return null;
    }
    const trimmed = String(match.Value).trim();
    return trimmed.length > 0 ? trimmed : null;
}

/** Reads an optional finite number parameter by case-insensitive name. */
export function ReadOptionalMeetingNumberParam(params: RunActionParams, name: string): number | undefined {
    const match = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (!match || match.Value === null || match.Value === undefined || match.Value === '') {
        return undefined;
    }
    const num = Number(match.Value);
    return Number.isFinite(num) ? num : undefined;
}

/** Reads an optional boolean parameter by case-insensitive name. */
export function ReadOptionalMeetingBooleanParam(params: RunActionParams, name: string): boolean | undefined {
    const match = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
    if (!match || match.Value === null || match.Value === undefined || match.Value === '') {
        return undefined;
    }
    if (typeof match.Value === 'boolean') {
        return match.Value;
    }
    const normalized = String(match.Value).trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
        return true;
    }
    if (normalized === 'false' || normalized === '0' || normalized === 'no') {
        return false;
    }
    return undefined;
}

/** Extracts trusted agent/application IDs from `RunActionParams.Context`. */
export function ExtractTrustedActionCallerContext(params: RunActionParams): {
    AgentId: string | null;
    ApplicationId: string | null;
} {
    const ctx = params.Context as { AgentID?: unknown; ApplicationID?: unknown } | undefined;
    const agentId = typeof ctx?.AgentID === 'string' && ctx.AgentID.trim().length > 0 ? ctx.AgentID.trim() : null;
    const applicationId =
        typeof ctx?.ApplicationID === 'string' && ctx.ApplicationID.trim().length > 0
            ? ctx.ApplicationID.trim()
            : null;
    return { AgentId: agentId, ApplicationId: applicationId };
}

/**
 * Extracts and validates all MJStorage recording sync parameters shared between
 * `Get Meeting Transcript` and `Sync Meeting Recordings`.
 */
export function ParseMeetingRecordingStorageActionParams(
    params: RunActionParams,
    mediaSelectionParamName: string,
    defaultSelection: MeetingRecordingMediaSelection
): ParsedRecordingActionOptions {
    const rawSelection =
        ReadOptionalMeetingStringParam(params, mediaSelectionParamName) ??
        (mediaSelectionParamName !== 'DownloadRecordings'
            ? ReadOptionalMeetingStringParam(params, 'DownloadRecordings')
            : null);

    let mediaSelection: MeetingRecordingMediaSelection = defaultSelection;
    if (rawSelection !== null) {
        const parsed = ParseMeetingRecordingMediaSelection(rawSelection);
        if (!parsed) {
            return {
                ValidationError: `Invalid ${mediaSelectionParamName} value '${rawSelection}'. Expected one of: none, audio, video, both.`,
            };
        }
        mediaSelection = parsed;
    }

    const rawDirectoryMode = ReadOptionalMeetingStringParam(params, 'DirectoryMode');
    let directoryMode: MeetingRecordingStorageOptions['DirectoryMode'];
    if (rawDirectoryMode !== null) {
        const parsedMode = ParseMeetingRecordingDirectoryMode(rawDirectoryMode);
        if (!parsedMode) {
            return {
                ValidationError: `Invalid DirectoryMode value '${rawDirectoryMode}'. Expected one of: flat, per-meeting, per-provider, per-date.`,
            };
        }
        directoryMode = parsedMode;
    }

    const rawDateFormat = ReadOptionalMeetingStringParam(params, 'DateFormat');
    let dateFormat: MeetingRecordingStorageOptions['DateFormat'];
    if (rawDateFormat !== null) {
        const parsedFmt = ParseMeetingRecordingDateFormat(rawDateFormat);
        if (!parsedFmt) {
            return {
                ValidationError: `Invalid DateFormat value '${rawDateFormat}'. Expected one of: YYYY-MM-DD, YYYYMMDD, YYYY-MM-DD_HHmmss.`,
            };
        }
        dateFormat = parsedFmt;
    }

    const maxFileSizeBytes = ReadOptionalMeetingNumberParam(params, 'MaxFileSizeBytes');
    if (maxFileSizeBytes !== undefined && maxFileSizeBytes <= 0) {
        return {
            ValidationError: 'MaxFileSizeBytes must be a positive number.',
        };
    }

    return {
        Options: {
            MediaSelection: mediaSelection,
            StorageAccountID: ReadOptionalMeetingStringParam(params, 'StorageAccountID') ?? undefined,
            StorageAccountName: ReadOptionalMeetingStringParam(params, 'StorageAccountName') ?? undefined,
            BaseDirectory: ReadOptionalMeetingStringParam(params, 'BaseDirectory') ?? undefined,
            CreateMeetingDirectory: ReadOptionalMeetingBooleanParam(params, 'CreateMeetingDirectory'),
            DirectoryMode: directoryMode,
            SubdirectoryTemplate: ReadOptionalMeetingStringParam(params, 'SubdirectoryTemplate') ?? undefined,
            FileNameTemplate: ReadOptionalMeetingStringParam(params, 'FileNameTemplate') ?? undefined,
            AudioFileNameTemplate: ReadOptionalMeetingStringParam(params, 'AudioFileNameTemplate') ?? undefined,
            VideoFileNameTemplate: ReadOptionalMeetingStringParam(params, 'VideoFileNameTemplate') ?? undefined,
            TranscriptFileNameTemplate:
                ReadOptionalMeetingStringParam(params, 'TranscriptFileNameTemplate') ?? undefined,
            AppendDate: ReadOptionalMeetingBooleanParam(params, 'AppendDate'),
            DateFormat: dateFormat,
            RegisterMJFile: ReadOptionalMeetingBooleanParam(params, 'RegisterMJFile'),
            SkipExisting: ReadOptionalMeetingBooleanParam(params, 'SkipExisting'),
            MaxFileSizeBytes: maxFileSizeBytes,
        },
    };
}
