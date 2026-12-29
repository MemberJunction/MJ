import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import {
    RetrieveMeetingTranscript,
    SyncMeetingRecordings,
    TranscriptAuthorizationError,
    type MeetingRecordingSyncResult,
    type PersistedTranscriptResult,
    type TranscriptMeetingRequest,
} from '@memberjunction/meeting-providers';
import {
    StorageAccountAccessDeniedError,
    TrackedFileAccessDeniedError,
} from '@memberjunction/storage';
import {
    ExtractTrustedActionCallerContext,
    ParseMeetingRecordingStorageActionParams,
    ReadOptionalMeetingNumberParam,
    ReadOptionalMeetingStringParam,
} from './meeting-recording-action-params';

/**
 * Thin core Action wrapper (`Get Meeting Transcript`) delegating to {@link RetrieveMeetingTranscript}
 * (and optionally {@link SyncMeetingRecordings} when `DownloadRecordings` is `'audio' | 'video' | 'both'`)
 * in `@memberjunction/meeting-providers`.
 *
 * When `DownloadRecordings` is omitted or `'none'`, behavior is 100% identical to transcript-only retrieval.
 */
@RegisterClass(BaseAction, 'Get Meeting Transcript')
export class GetMeetingTranscriptAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        if (!params.ContextUser || !params.ContextUser.ID?.trim()) {
            return {
                Success: false,
                ResultCode: 'NOT_AUTHORIZED',
                Message: 'An authenticated ContextUser is required to retrieve a meeting transcript.',
            };
        }

        const joinUrl = ReadOptionalMeetingStringParam(params, 'JoinUrl');
        const meetingProviderCode = ReadOptionalMeetingStringParam(params, 'MeetingProviderCode');
        const meetingProviderId = ReadOptionalMeetingStringParam(params, 'MeetingProviderID');
        const meetingProviderAccountId = ReadOptionalMeetingStringParam(params, 'MeetingProviderAccountID');
        const externalMeetingId = ReadOptionalMeetingStringParam(params, 'ExternalMeetingID');
        const transcriptFileId = ReadOptionalMeetingStringParam(params, 'TranscriptFileID');
        const title = ReadOptionalMeetingStringParam(params, 'Title');
        const organizerEmail = ReadOptionalMeetingStringParam(params, 'OrganizerEmail');
        const hostEntityId = ReadOptionalMeetingStringParam(params, 'HostEntityID');
        const hostRecordId = ReadOptionalMeetingStringParam(params, 'HostRecordID');
        const languageCode = ReadOptionalMeetingStringParam(params, 'LanguageCode');
        const maxRetryAttempts = ReadOptionalMeetingNumberParam(params, 'MaxRetryAttempts');

        if (!joinUrl && !meetingProviderCode && !meetingProviderId && !transcriptFileId) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message:
                    'Provide at least one of JoinUrl, MeetingProviderCode, MeetingProviderID, or TranscriptFileID.',
            };
        }

        if ((hostEntityId && !hostRecordId) || (!hostEntityId && hostRecordId)) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'HostEntityID and HostRecordID must either both be provided or both omitted.',
            };
        }

        const parsedStorage = ParseMeetingRecordingStorageActionParams(params, 'DownloadRecordings', 'none');
        if (parsedStorage.ValidationError || !parsedStorage.Options) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: parsedStorage.ValidationError ?? 'Invalid recording storage parameters.',
            };
        }

        const request: TranscriptMeetingRequest = {
            JoinUrl: joinUrl,
            MeetingProviderCode: meetingProviderCode,
            MeetingProviderID: meetingProviderId,
            MeetingProviderAccountID: meetingProviderAccountId,
            ExternalMeetingID: externalMeetingId,
            TranscriptFileID: transcriptFileId,
            Title: title,
            OrganizerEmail: organizerEmail,
            HostEntityID: hostEntityId,
            HostRecordID: hostRecordId,
            LanguageCode: languageCode,
        };

        const { AgentId, ApplicationId } = ExtractTrustedActionCallerContext(params);
        const retrievalOptions = {
            Retry: maxRetryAttempts !== undefined ? { MaxAttempts: maxRetryAttempts } : undefined,
            AgentId,
            ApplicationId,
            RequireExplicitBinding: true,
            MeetingProviderAccountID: meetingProviderAccountId,
            MetadataProvider: params.Provider,
        };

        try {
            const result = await RetrieveMeetingTranscript(request, params.ContextUser, retrievalOptions);

            let syncedRecordings: MeetingRecordingSyncResult | undefined;
            if (result.Status === 'Ready' && parsedStorage.Options.MediaSelection !== 'none') {
                syncedRecordings = await SyncMeetingRecordings(request, params.ContextUser, {
                    Storage: parsedStorage.Options,
                    Retrieval: retrievalOptions,
                    MetadataProvider: params.Provider,
                });
            }

            return this.mapResultToActionResponse(result, syncedRecordings);
        } catch (error) {
            if (
                error instanceof TranscriptAuthorizationError ||
                error instanceof StorageAccountAccessDeniedError ||
                error instanceof TrackedFileAccessDeniedError
            ) {
                return {
                    Success: false,
                    ResultCode: 'NOT_AUTHORIZED',
                    Message: error.message,
                };
            }
            return {
                Success: false,
                ResultCode: 'OPERATION_FAILED',
                Message: `Get Meeting Transcript failed: ${error instanceof Error ? error.message : String(error)}`,
            };
        }
    }

    private mapResultToActionResponse(
        result: PersistedTranscriptResult,
        syncedRecordings?: MeetingRecordingSyncResult
    ): ActionResultSimple {
        const outputParams: ActionParam[] = [
            { Name: 'Status', Value: result.Status, Type: 'Output' },
            { Name: 'TranscriptID', Value: result.TranscriptID, Type: 'Output' },
            { Name: 'TranscriptionRunID', Value: result.TranscriptionRunID, Type: 'Output' },
            { Name: 'MeetingProviderID', Value: result.MeetingProviderID, Type: 'Output' },
            { Name: 'ExternalTranscriptKey', Value: result.ExternalTranscriptKey, Type: 'Output' },
            { Name: 'CredentialMode', Value: result.CredentialMode, Type: 'Output' },
            { Name: 'Deduplicated', Value: result.Deduplicated, Type: 'Output' },
            { Name: 'SegmentCount', Value: result.SegmentCount, Type: 'Output' },
            { Name: 'WordCount', Value: result.WordCount, Type: 'Output' },
            { Name: 'DurationMs', Value: result.DurationMs, Type: 'Output' },
            { Name: 'Speakers', Value: result.Speakers, Type: 'Output' },
            { Name: 'PlainText', Value: result.PlainText, Type: 'Output' },
        ];

        if (syncedRecordings) {
            outputParams.push(
                { Name: 'SyncedRecordings', Value: syncedRecordings, Type: 'Output' },
                { Name: 'SyncedRecordingCount', Value: syncedRecordings.Synced.length, Type: 'Output' },
                { Name: 'TotalBytesUploaded', Value: syncedRecordings.TotalBytesUploaded, Type: 'Output' }
            );
        }

        switch (result.Status) {
            case 'Ready':
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: syncedRecordings ? `${result.Message} ${syncedRecordings.Message}` : result.Message,
                    Params: outputParams,
                };
            case 'NotReady':
                return {
                    Success: false,
                    ResultCode: 'NOT_READY',
                    Message: result.Message,
                    Params: outputParams,
                };
            case 'NotConfigured':
                return {
                    Success: false,
                    ResultCode: 'NOT_CONFIGURED',
                    Message: result.Message,
                    Params: outputParams,
                };
            case 'UnsupportedProvider':
                return {
                    Success: false,
                    ResultCode: 'UNSUPPORTED_PROVIDER',
                    Message: result.Message,
                    Params: outputParams,
                };
        }
    }
}
