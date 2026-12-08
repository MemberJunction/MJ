import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import {
    RetrieveMeetingTranscript,
    TranscriptAuthorizationError,
    type PersistedTranscriptResult,
    type TranscriptMeetingRequest,
} from './base-transcript-source';

/**
 * Thin core Action wrapper (`Get Meeting Transcript`) delegating to {@link RetrieveMeetingTranscript}.
 *
 * Accepts a meeting join URL, provider code/ID + external meeting ID, or an attached `MJ: Files` ID;
 * resolves the active `MJ: Meeting Providers` driver (`ZoomTranscriptSource`, `TeamsTranscriptSource`,
 * `GoogleMeetTranscriptSource`, or `AttachedFileTranscriptSource`); enforces per-user OAuth precedence
 * and base-class host/attendee authorization under org-wide credentials; and persists normalized
 * `MJ: Transcripts`, `MJ: Transcription Runs`, and `MJ: Transcript Segments` idempotently.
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

        const joinUrl = this.readOptionalStringParam(params, 'JoinUrl');
        const meetingProviderCode = this.readOptionalStringParam(params, 'MeetingProviderCode');
        const meetingProviderId = this.readOptionalStringParam(params, 'MeetingProviderID');
        const externalMeetingId = this.readOptionalStringParam(params, 'ExternalMeetingID');
        const transcriptFileId = this.readOptionalStringParam(params, 'TranscriptFileID');
        const title = this.readOptionalStringParam(params, 'Title');
        const organizerEmail = this.readOptionalStringParam(params, 'OrganizerEmail');
        const hostEntityId = this.readOptionalStringParam(params, 'HostEntityID');
        const hostRecordId = this.readOptionalStringParam(params, 'HostRecordID');
        const languageCode = this.readOptionalStringParam(params, 'LanguageCode');
        const maxRetryAttempts = this.readOptionalNumberParam(params, 'MaxRetryAttempts');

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

        const request: TranscriptMeetingRequest = {
            JoinUrl: joinUrl,
            MeetingProviderCode: meetingProviderCode,
            MeetingProviderID: meetingProviderId,
            ExternalMeetingID: externalMeetingId,
            TranscriptFileID: transcriptFileId,
            Title: title,
            OrganizerEmail: organizerEmail,
            HostEntityID: hostEntityId,
            HostRecordID: hostRecordId,
            LanguageCode: languageCode,
        };

        const ctx = params.Context as { AgentID?: unknown; ApplicationID?: unknown } | undefined;
        const trustedAgentId = typeof ctx?.AgentID === 'string' && ctx.AgentID.trim().length > 0 ? ctx.AgentID.trim() : null;
        const trustedAppId =
            typeof ctx?.ApplicationID === 'string' && ctx.ApplicationID.trim().length > 0
                ? ctx.ApplicationID.trim()
                : null;

        try {
            const result = await RetrieveMeetingTranscript(request, params.ContextUser, {
                Retry: maxRetryAttempts !== undefined ? { MaxAttempts: maxRetryAttempts } : undefined,
                AgentId: trustedAgentId,
                ApplicationId: trustedAppId,
                RequireExplicitBinding: true,
                MetadataProvider: params.Provider,
            });
            return this.mapResultToActionResponse(result);
        } catch (error) {
            if (error instanceof TranscriptAuthorizationError) {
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

    private mapResultToActionResponse(result: PersistedTranscriptResult): ActionResultSimple {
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

        switch (result.Status) {
            case 'Ready':
                return {
                    Success: true,
                    ResultCode: 'SUCCESS',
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

    private readOptionalStringParam(params: RunActionParams, name: string): string | null {
        const match = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
        if (!match || match.Value === null || match.Value === undefined) {
            return null;
        }
        const trimmed = String(match.Value).trim();
        return trimmed.length > 0 ? trimmed : null;
    }

    private readOptionalNumberParam(params: RunActionParams, name: string): number | undefined {
        const match = params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase());
        if (!match || match.Value === null || match.Value === undefined || match.Value === '') {
            return undefined;
        }
        const num = Number(match.Value);
        return Number.isFinite(num) ? num : undefined;
    }
}
