import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import {
    SyncMeetingRecordings,
    TranscriptAuthorizationError,
    type MeetingRecordingSyncResult,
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
 * Dedicated thin core Action wrapper (`Sync Meeting Recordings`) delegating to
 * {@link SyncMeetingRecordings} in `@memberjunction/meeting-providers`.
 *
 * Downloads cloud audio and/or video recordings from Zoom, Microsoft Teams, or Google Meet into a
 * configured MJStorage account with customizable directory hierarchies, file naming templates,
 * `SkipExisting` idempotency, SSRF/size-cap protections, and optional `MJ: Files` registration.
 */
@RegisterClass(BaseAction, 'Sync Meeting Recordings')
export class SyncMeetingRecordingsAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        if (!params.ContextUser || !params.ContextUser.ID?.trim()) {
            return {
                Success: false,
                ResultCode: 'NOT_AUTHORIZED',
                Message: 'An authenticated ContextUser is required to sync meeting recordings.',
            };
        }

        const joinUrl = ReadOptionalMeetingStringParam(params, 'JoinUrl');
        const meetingProviderCode = ReadOptionalMeetingStringParam(params, 'MeetingProviderCode');
        const meetingProviderId = ReadOptionalMeetingStringParam(params, 'MeetingProviderID');
        const meetingProviderAccountId = ReadOptionalMeetingStringParam(params, 'MeetingProviderAccountID');
        const externalMeetingId = ReadOptionalMeetingStringParam(params, 'ExternalMeetingID');
        const title = ReadOptionalMeetingStringParam(params, 'Title');
        const organizerEmail = ReadOptionalMeetingStringParam(params, 'OrganizerEmail');
        const startsAt = ReadOptionalMeetingStringParam(params, 'StartsAt');
        const maxRetryAttempts = ReadOptionalMeetingNumberParam(params, 'MaxRetryAttempts');

        if (!joinUrl && !meetingProviderCode && !meetingProviderId) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'Provide at least one of JoinUrl, MeetingProviderCode, or MeetingProviderID.',
            };
        }

        const parsedStorage = ParseMeetingRecordingStorageActionParams(params, 'MediaSelection', 'both');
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
            Title: title,
            OrganizerEmail: organizerEmail,
            StartsAt: startsAt,
        };

        const { AgentId, ApplicationId } = ExtractTrustedActionCallerContext(params);

        try {
            const result = await SyncMeetingRecordings(request, params.ContextUser, {
                Storage: parsedStorage.Options,
                Retrieval: {
                    Retry: maxRetryAttempts !== undefined ? { MaxAttempts: maxRetryAttempts } : undefined,
                    AgentId,
                    ApplicationId,
                    RequireExplicitBinding: true,
                    MeetingProviderAccountID: meetingProviderAccountId,
                    MetadataProvider: params.Provider,
                },
                MetadataProvider: params.Provider,
            });
            return this.mapResultToActionResponse(result);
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
                Message: `Sync Meeting Recordings failed: ${error instanceof Error ? error.message : String(error)}`,
            };
        }
    }

    private mapResultToActionResponse(result: MeetingRecordingSyncResult): ActionResultSimple {
        const outputParams: ActionParam[] = [
            { Name: 'Status', Value: result.Status, Type: 'Output' },
            { Name: 'MeetingProviderID', Value: result.MeetingProviderID, Type: 'Output' },
            { Name: 'MeetingProviderAccountID', Value: result.MeetingProviderAccountID ?? null, Type: 'Output' },
            { Name: 'CredentialMode', Value: result.CredentialMode, Type: 'Output' },
            { Name: 'StorageAccountID', Value: result.StorageAccountID, Type: 'Output' },
            { Name: 'BaseDirectory', Value: result.BaseDirectory, Type: 'Output' },
            { Name: 'SyncedRecordings', Value: result.Synced, Type: 'Output' },
            { Name: 'SkippedRecordings', Value: result.Skipped, Type: 'Output' },
            { Name: 'FailedRecordings', Value: result.Failed, Type: 'Output' },
            { Name: 'SyncedCount', Value: result.Synced.length, Type: 'Output' },
            { Name: 'SkippedCount', Value: result.Skipped.length, Type: 'Output' },
            { Name: 'FailedCount', Value: result.Failed.length, Type: 'Output' },
            { Name: 'TotalBytesUploaded', Value: result.TotalBytesUploaded, Type: 'Output' },
        ];

        switch (result.Status) {
            case 'Synced':
            case 'Skipped':
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
                    Message: result.Message,
                    Params: outputParams,
                };
            case 'NoMatchingRecordings':
                return {
                    Success: true,
                    ResultCode: 'NO_MATCHING_RECORDINGS',
                    Message: result.Message,
                    Params: outputParams,
                };
            case 'PartialSuccess':
                return {
                    Success: false,
                    ResultCode: 'PARTIAL_SUCCESS',
                    Message: result.Message,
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
