import { randomInt, randomUUID } from 'crypto';
import {
    Metadata,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    type MJMeetingEntity,
    type MJMeetingProviderEntity,
    type MJUserEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    FormatDialInDisplay,
    FormatDialInTelUri,
    FormatMeetingJoinUrl,
} from '@memberjunction/livekit-room-core';
import {
    BaseMeetingProvider,
    MeetingProviderOperationError,
    type NormalizedPlatformMeetingInput,
    type PlatformMeetingDetails,
    type ProviderCreateMeetingOutput,
    type ProviderMeetingOwnerLookup,
} from '../../base/base-meeting-provider.js';
import type { ResolvedMeetingCredential } from '../../base/meeting-provider-credentials.js';

/** Canonical MJ entity name for Core meetings (`__mj.Meeting`). */
export const CORE_MEETING_ENTITY_NAME = 'MJ: Meetings' as const;
const USERS_ENTITY_NAME = 'MJ: Users' as const;

/** Ambiguity-free alphanumeric alphabet matching MJServer's JoinCode generator. */
const JOIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Length of generated MJ Meet join codes (~50 bits of entropy, matching MJServer). */
export const MJ_MEET_JOIN_CODE_LENGTH = 10; // 10-character join code provides ~50 bits of entropy
/** Maximum collision-check retries when generating a unique JoinCode before failing closed. */
const MAX_JOIN_CODE_GENERATION_ATTEMPTS = 10; // Bounds DB collision probes per meeting creation
/** Standard UUID pattern used to distinguish primary key lookups from JoinCode lookups. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface MJMeetProviderConfig {
    publicBaseUrl?: string;
    defaultAccessPolicy?: MJMeetingEntity['AccessPolicy'];
    defaultWaitingRoomEnabled?: boolean;
    defaultRecordingPolicy?: MJMeetingEntity['RecordingPolicy'];
    defaultAllowPhoneDialIn?: boolean;
}

/**
 * Generates a collision-safe 10-character alphanumeric `JoinCode` by verifying uniqueness
 * against Core `MJ: Meetings`. Fails closed if all retry attempts collide.
 */
export async function GenerateUniqueMJMeetJoinCode(
    contextUser: UserInfo,
    metadataProvider?: IMetadataProvider
): Promise<string> {
    const md = metadataProvider ?? Metadata.Provider;
    const rv = RunView.FromMetadataProvider(md);
    for (let attempt = 0; attempt < MAX_JOIN_CODE_GENERATION_ATTEMPTS; attempt++) {
        let candidate = '';
        for (let i = 0; i < MJ_MEET_JOIN_CODE_LENGTH; i++) {
            candidate += JOIN_CODE_ALPHABET[randomInt(JOIN_CODE_ALPHABET.length)];
        }
        const check = await rv.RunView<{ ID: string }>(
            {
                EntityName: CORE_MEETING_ENTITY_NAME,
                ExtraFilter: `JoinCode = '${EscapeSQLString(candidate)}'`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!check.Success) {
            throw new MeetingProviderOperationError(
                'PROVIDER_ERROR',
                `Failed to verify JoinCode uniqueness: ${check.ErrorMessage ?? 'unknown error'}`
            );
        }
        if (check.Results.length === 0) {
            return candidate;
        }
    }
    throw new MeetingProviderOperationError(
        'PROVIDER_ERROR',
        'Unable to allocate a unique MJ Meet JoinCode after maximum collision retries.'
    );
}

/**
 * Native MemberJunction meeting provider (`MJ: Meeting Providers.Code = 'MJMeet'`).
 *
 * Operates directly on Core `MJ: Meetings` under the calling `contextUser` with zero external
 * OAuth tokens or connected accounts (`RequiresProviderCredentials === false`). Preserves
 * optional polymorphic provenance (`SourceEntityID`, `SourceRecordID`), generates collision-safe
 * 10-character `JoinCode` values, and formats `/meet/<JoinCode>` join URLs plus one-tap
 * `tel:+1...,,PIN#` dial-in strings via `@memberjunction/livekit-room-core`.
 */
@RegisterClass(BaseMeetingProvider, 'MJMeetProvider')
export class MJMeetProvider extends BaseMeetingProvider {
    public override get DriverKey(): string {
        return 'MJMeetProvider';
    }

    public override get ProviderDisplayName(): string {
        return 'MJ Meet';
    }

    public override get RequiresProviderCredentials(): boolean {
        return false;
    }

    protected override ValidateCredential(
        _provider: MJMeetingProviderEntity,
        _credential: ResolvedMeetingCredential
    ): boolean {
        return true;
    }

    protected override async DoCreateMeeting(
        provider: MJMeetingProviderEntity,
        input: NormalizedPlatformMeetingInput,
        _credential: ResolvedMeetingCredential,
        hostEmail: string | null,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ProviderCreateMeetingOutput> {
        const md = metadataProvider ?? Metadata.Provider;
        const config = this.ParseProviderConfig<MJMeetProviderConfig>(provider);
        const joinCode = await GenerateUniqueMJMeetJoinCode(contextUser, md);

        const meeting = await md.GetEntityObject<MJMeetingEntity>(
            CORE_MEETING_ENTITY_NAME,
            contextUser
        );
        meeting.NewRecord();
        meeting.Title = input.Title;
        meeting.Description = input.Description || null;
        meeting.HostUserID = contextUser.ID;
        meeting.RoomName = `mj-meet-${randomUUID()}`;
        meeting.Status = 'Scheduled';
        meeting.ScheduledStartAt = input.StartsAt;
        meeting.ScheduledEndAt = input.EndsAt;
        meeting.JoinCode = joinCode;
        meeting.AccessPolicy = input.AccessPolicy ?? config.defaultAccessPolicy ?? 'Open';
        meeting.WaitingRoomEnabled =
            input.WaitingRoomEnabled ?? config.defaultWaitingRoomEnabled ?? false;
        meeting.RecordingPolicy = input.RecordingPolicy ?? config.defaultRecordingPolicy ?? 'Allowed';
        meeting.AllowPhoneDialIn =
            input.AllowPhoneDialIn ?? config.defaultAllowPhoneDialIn ?? false;

        if (input.DialInPhoneNumberID) {
            meeting.DialInPhoneNumberID = input.DialInPhoneNumberID;
        }
        if (input.DialInCode) {
            meeting.DialInCode = input.DialInCode;
        }
        if (input.SourceEntityID && input.SourceRecordID) {
            meeting.SourceEntityID = input.SourceEntityID;
            meeting.SourceRecordID = input.SourceRecordID;
        }

        const saved = await meeting.Save();
        if (!saved) {
            throw new MeetingProviderOperationError(
                'PROVIDER_ERROR',
                `Failed to create MJ Meet record: ${meeting.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }

        const baseUrl = input.BaseUrl ?? config.publicBaseUrl ?? null;
        const joinUrl = FormatMeetingJoinUrl(joinCode, baseUrl);
        const dialInPhone = input.DialInPhoneNumber ?? meeting.DialInPhoneNumber ?? null;
        const dialInCode = input.DialInCode ?? meeting.DialInCode ?? null;
        const dialInDetails = formatDialInDetails(dialInPhone, dialInCode);

        return {
            JoinURL: joinUrl,
            ProviderMeetingID: meeting.ID,
            DialInDetails: dialInDetails,
            StartURL: joinUrl,
            HostEmail: hostEmail ?? contextUser.Email ?? null,
        };
    }

    protected override async DoGetMeeting(
        provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        _credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<PlatformMeetingDetails | null> {
        const md = metadataProvider ?? Metadata.Provider;
        const meeting = await this.loadMeetingByIdOrJoinCode(providerMeetingId, contextUser, md);
        if (!meeting) {
            return null;
        }
        const config = this.ParseProviderConfig<MJMeetProviderConfig>(provider);
        const joinCode = meeting.JoinCode?.trim() || null;
        const joinUrl = joinCode
            ? FormatMeetingJoinUrl(joinCode, config.publicBaseUrl)
            : FormatMeetingJoinUrl(meeting.ID, config.publicBaseUrl);
        const dialInTelUri = meeting.AllowPhoneDialIn
            ? FormatDialInTelUri(meeting.DialInPhoneNumber, meeting.DialInCode)
            : null;
        const dialInDetails = meeting.AllowPhoneDialIn
            ? formatDialInDetails(meeting.DialInPhoneNumber, meeting.DialInCode)
            : null;

        return {
            ProviderMeetingID: meeting.ID,
            MeetingProviderID: provider.ID,
            Title: meeting.Title,
            Description: meeting.Description,
            Status: meeting.Status,
            JoinURL: joinUrl,
            JoinCode: joinCode,
            DialInDetails: dialInDetails,
            DialInTelUri: dialInTelUri,
            StartsAt: meeting.ScheduledStartAt,
            EndsAt: meeting.ScheduledEndAt,
            HostUserID: meeting.HostUserID,
            SourceEntityID: meeting.SourceEntityID,
            SourceRecordID: meeting.SourceRecordID,
            AccessPolicy: meeting.AccessPolicy,
            WaitingRoomEnabled: meeting.WaitingRoomEnabled,
            RecordingPolicy: meeting.RecordingPolicy,
        };
    }

    protected override async DoGetMeetingOwner(
        _provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        _credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ProviderMeetingOwnerLookup> {
        const md = metadataProvider ?? Metadata.Provider;
        const meeting = await this.loadMeetingByIdOrJoinCode(providerMeetingId, contextUser, md);
        if (!meeting) {
            return { Found: false };
        }
        if (UUIDsEqual(meeting.HostUserID, contextUser.ID)) {
            return { Found: true, HostEmail: contextUser.Email ?? null };
        }
        const hostEmail = await this.lookupUserEmail(meeting.HostUserID, contextUser, md);
        return { Found: true, HostEmail: hostEmail };
    }

    protected override async DoUpdateMeeting(
        _provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        input: NormalizedPlatformMeetingInput,
        _credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<void> {
        const md = metadataProvider ?? Metadata.Provider;
        const meeting = await this.loadMeetingByIdOrJoinCode(providerMeetingId, contextUser, md);
        if (!meeting) {
            throw new MeetingProviderOperationError(
                'PROVIDER_ERROR',
                `MJ Meet record '${providerMeetingId}' was not found.`
            );
        }
        this.assertHostOrOwner(meeting, contextUser, 'update');

        meeting.Title = input.Title;
        meeting.Description = input.Description || null;
        meeting.ScheduledStartAt = input.StartsAt;
        meeting.ScheduledEndAt = input.EndsAt;
        if (input.AccessPolicy) {
            meeting.AccessPolicy = input.AccessPolicy;
        }
        if (input.WaitingRoomEnabled !== null) {
            meeting.WaitingRoomEnabled = input.WaitingRoomEnabled;
        }
        if (input.RecordingPolicy) {
            meeting.RecordingPolicy = input.RecordingPolicy;
        }
        if (input.AllowPhoneDialIn !== null) {
            meeting.AllowPhoneDialIn = input.AllowPhoneDialIn;
        }
        if (input.DialInPhoneNumberID !== null) {
            meeting.DialInPhoneNumberID = input.DialInPhoneNumberID;
        }
        if (input.DialInCode !== null) {
            meeting.DialInCode = input.DialInCode;
        }
        if (input.SourceEntityID && input.SourceRecordID) {
            meeting.SourceEntityID = input.SourceEntityID;
            meeting.SourceRecordID = input.SourceRecordID;
        }

        const saved = await meeting.Save();
        if (!saved) {
            throw new MeetingProviderOperationError(
                'PROVIDER_ERROR',
                `Failed to update MJ Meet record '${meeting.ID}': ${meeting.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
    }

    protected override async DoDeleteMeeting(
        _provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        _credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<void> {
        const md = metadataProvider ?? Metadata.Provider;
        const meeting = await this.loadMeetingByIdOrJoinCode(providerMeetingId, contextUser, md);
        if (!meeting) {
            return;
        }
        this.assertHostOrOwner(meeting, contextUser, 'cancel');

        if (meeting.Status === 'Cancelled') {
            return;
        }
        meeting.Status = 'Cancelled';
        const saved = await meeting.Save();
        if (!saved) {
            throw new MeetingProviderOperationError(
                'PROVIDER_ERROR',
                `Failed to cancel MJ Meet record '${meeting.ID}': ${meeting.LatestResult?.CompleteMessage ?? 'unknown error'}`
            );
        }
    }

    private assertHostOrOwner(
        meeting: MJMeetingEntity,
        contextUser: UserInfo,
        operation: 'update' | 'cancel'
    ): void {
        if (contextUser.Type?.trim() === 'Owner' || UUIDsEqual(meeting.HostUserID, contextUser.ID)) {
            return;
        }
        throw new MeetingProviderOperationError(
            'NOT_AUTHORIZED',
            `Caller is not the host of MJ Meet '${meeting.ID}' and cannot ${operation} it.`
        );
    }

    private async loadMeetingByIdOrJoinCode(
        idOrCode: string,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<MJMeetingEntity | null> {
        const trimmed = idOrCode.trim();
        if (!trimmed) {
            return null;
        }
        if (UUID_PATTERN.test(trimmed)) {
            const entity = await md.GetEntityObject<MJMeetingEntity>(
                CORE_MEETING_ENTITY_NAME,
                contextUser
            );
            const loaded = await entity.Load(trimmed);
            return loaded ? entity : null;
        }
        const rv = RunView.FromMetadataProvider(md);
        const result = await rv.RunView<MJMeetingEntity>(
            {
                EntityName: CORE_MEETING_ENTITY_NAME,
                ExtraFilter: `JoinCode = '${EscapeSQLString(trimmed.toUpperCase())}'`,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            contextUser
        );
        if (!result.Success || result.Results.length === 0) {
            return null;
        }
        return result.Results[0];
    }

    private async lookupUserEmail(
        userId: string,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<string | null> {
        const rv = RunView.FromMetadataProvider(md);
        const res = await rv.RunView<Pick<MJUserEntity, 'Email'>>(
            {
                EntityName: USERS_ENTITY_NAME,
                ExtraFilter: `ID = '${EscapeSQLString(userId)}'`,
                Fields: ['Email'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success || res.Results.length === 0) {
            return null;
        }
        return res.Results[0]?.Email?.trim() || null;
    }
}

function formatDialInDetails(
    phoneNumber: string | null | undefined,
    pin: string | null | undefined
): string | null {
    const telUri = FormatDialInTelUri(phoneNumber, pin);
    if (!telUri) {
        return null;
    }
    const display = FormatDialInDisplay(phoneNumber, pin);
    return display ? `${display} (${telUri})` : telUri;
}
