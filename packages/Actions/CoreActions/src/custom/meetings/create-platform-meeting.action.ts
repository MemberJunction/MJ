import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import {
    CreatePlatformMeeting,
    MeetingProviderOperationError,
    type PlatformMeetingInput,
    type PlatformMeetingResult,
} from '@memberjunction/meeting-providers';
import {
    ExtractTrustedActionCallerContext,
    ReadOptionalMeetingStringParam,
} from './meeting-recording-action-params';

/**
 * Thin core Action wrapper (`Create Platform Meeting`) delegating to {@link CreatePlatformMeeting}
 * in `@memberjunction/meeting-providers`.
 *
 * Schedules a standalone online meeting on a registered `MJ: Meeting Providers` platform
 * (for example Zoom via `ZoomMeetingProvider`) using per-user OAuth first, an explicit or default
 * `MJ: Meeting Provider Accounts` row second, or legacy `OrgCredentialID` third.
 */
@RegisterClass(BaseAction, 'Create Platform Meeting')
export class CreatePlatformMeetingAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        if (!params.ContextUser || !params.ContextUser.ID?.trim()) {
            return {
                Success: false,
                ResultCode: 'NOT_AUTHORIZED',
                Message: 'An authenticated ContextUser is required to create a platform meeting.',
            };
        }

        const meetingProviderId = ReadOptionalMeetingStringParam(params, 'MeetingProviderID');
        const meetingProviderCode = ReadOptionalMeetingStringParam(params, 'MeetingProviderCode');
        const meetingProviderAccountId = ReadOptionalMeetingStringParam(params, 'MeetingProviderAccountID');
        const title = ReadOptionalMeetingStringParam(params, 'Title');
        const startsAtRaw = ReadOptionalMeetingStringParam(params, 'StartsAt');
        const endsAtRaw = ReadOptionalMeetingStringParam(params, 'EndsAt');
        const timeZone = ReadOptionalMeetingStringParam(params, 'TimeZone');
        const description = ReadOptionalMeetingStringParam(params, 'Description');
        const hostEmail = ReadOptionalMeetingStringParam(params, 'HostEmail');

        if (!meetingProviderId && !meetingProviderCode) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'Provide either MeetingProviderID or MeetingProviderCode.',
            };
        }

        if (!title || !startsAtRaw || !endsAtRaw) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'Title, StartsAt, and EndsAt are required parameters.',
            };
        }

        const startsAt = new Date(startsAtRaw);
        const endsAt = new Date(endsAtRaw);
        if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime())) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'StartsAt and EndsAt must be valid ISO-8601 date strings.',
            };
        }

        if (endsAt.getTime() <= startsAt.getTime()) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'EndsAt must be strictly after StartsAt.',
            };
        }

        const input: PlatformMeetingInput = {
            Title: title,
            StartsAt: startsAt,
            EndsAt: endsAt,
            TimeZone: timeZone,
            Description: description,
            HostEmail: hostEmail,
        };

        const { AgentId, ApplicationId } = ExtractTrustedActionCallerContext(params);

        try {
            const result = await CreatePlatformMeeting(
                {
                    MeetingProviderID: meetingProviderId,
                    MeetingProviderCode: meetingProviderCode,
                },
                input,
                params.ContextUser,
                {
                    AgentId,
                    ApplicationId,
                    RequireExplicitBinding: true,
                    MeetingProviderAccountID: meetingProviderAccountId,
                    MetadataProvider: params.Provider,
                }
            );
            return this.buildSuccessResponse(result);
        } catch (error) {
            if (error instanceof MeetingProviderOperationError) {
                return {
                    Success: false,
                    ResultCode: this.mapErrorCode(error.Code),
                    Message: error.message,
                };
            }
            return {
                Success: false,
                ResultCode: 'OPERATION_FAILED',
                Message: `Create Platform Meeting failed: ${error instanceof Error ? error.message : String(error)}`,
            };
        }
    }

    private buildSuccessResponse(result: PlatformMeetingResult): ActionResultSimple {
        const outputParams: ActionParam[] = [
            { Name: 'JoinURL', Value: result.JoinURL, Type: 'Output' },
            { Name: 'ProviderMeetingID', Value: result.ProviderMeetingID, Type: 'Output' },
            { Name: 'DialInDetails', Value: result.DialInDetails, Type: 'Output' },
            { Name: 'StartURL', Value: result.StartURL ?? null, Type: 'Output' },
            { Name: 'MeetingProviderID', Value: result.MeetingProviderID, Type: 'Output' },
            { Name: 'CredentialMode', Value: result.CredentialMode, Type: 'Output' },
            { Name: 'HostEmail', Value: result.HostEmail ?? null, Type: 'Output' },
        ];

        return {
            Success: true,
            ResultCode: 'SUCCESS',
            Message: `Platform meeting created (${result.ProviderMeetingID}).`,
            Params: outputParams,
        };
    }

    private mapErrorCode(code: MeetingProviderOperationError['Code']): string {
        switch (code) {
            case 'INVALID_INPUT':
                return 'INVALID_PARAMS';
            case 'NOT_CONFIGURED':
                return 'NOT_CONFIGURED';
            case 'UNSUPPORTED_PROVIDER':
                return 'UNSUPPORTED_PROVIDER';
            case 'NOT_AUTHORIZED':
                return 'NOT_AUTHORIZED';
            case 'TRANSIENT_FAILURE':
            case 'PROVIDER_ERROR':
                return 'OPERATION_FAILED';
        }
    }
}
