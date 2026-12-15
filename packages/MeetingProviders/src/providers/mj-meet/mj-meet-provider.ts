import { randomInt, randomUUID } from 'crypto';
import {
    LogError,
    Metadata,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    type MJMeetingEntity,
    type MJMeetingParticipantEntity,
    type MJMeetingProviderEntity,
    type MJPhoneNumberEntity,
    type MJUserEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    BaseMeetingProvider,
    MeetingProviderOperationError,
    type NormalizedPlatformMeetingInput,
    type PlatformMeetingAttendee,
    type PlatformMeetingDetails,
    type ProviderCreateMeetingOutput,
    type ProviderMeetingOwnerLookup,
} from '../../base/base-meeting-provider.js';
import type { ResolvedMeetingCredential } from '../../base/meeting-provider-credentials.js';
import {
    FormatMJMeetDialInDisplay,
    FormatMJMeetDialInTelUri,
    FormatMJMeetJoinUrl,
} from './mj-meet-url-helpers.js';

/** Canonical MJ entity name for Core meetings (`__mj.Meeting`). */
export const CORE_MEETING_ENTITY_NAME = 'MJ: Meetings' as const;
const MEETING_PARTICIPANTS_ENTITY_NAME = 'MJ: Meeting Participants' as const;
const PHONE_NUMBERS_ENTITY_NAME = 'MJ: Phone Numbers' as const;
const USERS_ENTITY_NAME = 'MJ: Users' as const;

/** Ambiguity-free alphanumeric alphabet matching MJServer's JoinCode generator. */
const JOIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Length of generated MJ Meet join codes (~50 bits of entropy, matching MJServer). */
export const MJ_MEET_JOIN_CODE_LENGTH = 10; // 10-character join code provides ~50 bits of entropy
/** Maximum collision-check retries when generating a unique JoinCode before failing closed. */
const MAX_JOIN_CODE_GENERATION_ATTEMPTS = 10; // Bounds DB collision probes per meeting creation
/** Minimum 6-digit numeric dial-in PIN value (inclusive), matching MeetingDialInService. */
const MIN_DIAL_IN_PIN = 100_000; // Lower bound of 6-digit DTMF conference PIN range
/** Upper bound (exclusive) for 6-digit numeric dial-in PIN generation, matching MeetingDialInService. */
const MAX_DIAL_IN_PIN_EXCLUSIVE = 1_000_000; // Upper exclusive bound of 6-digit DTMF conference PIN range
/** Maximum collision-check retries when generating a unique dial-in PIN before failing closed. */
const MAX_DIAL_IN_CODE_GENERATION_ATTEMPTS = 10; // Bounds active-meeting PIN collision probes
/** Standard UUID pattern used to distinguish primary key lookups from JoinCode lookups. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface MJMeetProviderConfig {
    publicBaseUrl?: string;
    defaultAccessPolicy?: MJMeetingEntity['AccessPolicy'];
    defaultWaitingRoomEnabled?: boolean;
    defaultRecordingPolicy?: MJMeetingEntity['RecordingPolicy'];
    defaultAllowPhoneDialIn?: boolean;
}

interface ResolvedDialInAllocation {
    PhoneNumberID: string;
    PhoneNumber: string | null;
    DialInCode: string;
}

function getUniquenessProbeUser(fallbackUser: UserInfo): UserInfo {
    try {
        return UserCache.Instance?.GetSystemUser() ?? fallbackUser;
    } catch {
        return fallbackUser;
    }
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
    const probeUser = getUniquenessProbeUser(contextUser);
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
            probeUser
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
 * Generates a cryptographically random, collision-safe 6-digit dial-in PIN for `phoneNumberId`,
 * verifying uniqueness across all active (`Live` / `Scheduled`) meetings sharing that line.
 */
export async function GenerateUniqueMJMeetDialInCode(
    phoneNumberId: string,
    contextUser: UserInfo,
    metadataProvider?: IMetadataProvider
): Promise<string> {
    const md = metadataProvider ?? Metadata.Provider;
    const rv = RunView.FromMetadataProvider(md);
    const probeUser = getUniquenessProbeUser(contextUser);
    const escapedPhoneId = EscapeSQLString(phoneNumberId.trim());

    for (let attempt = 0; attempt < MAX_DIAL_IN_CODE_GENERATION_ATTEMPTS; attempt++) {
        const candidate = randomInt(MIN_DIAL_IN_PIN, MAX_DIAL_IN_PIN_EXCLUSIVE).toString();
        const check = await rv.RunView<{ ID: string }>(
            {
                EntityName: CORE_MEETING_ENTITY_NAME,
                ExtraFilter:
                    `DialInPhoneNumberID = '${escapedPhoneId}' ` +
                    `AND DialInCode = '${EscapeSQLString(candidate)}' ` +
                    `AND Status IN ('Live', 'Scheduled')`,
                Fields: ['ID'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            probeUser
        );
        if (!check.Success) {
            throw new MeetingProviderOperationError(
                'PROVIDER_ERROR',
                `Failed to verify DialInCode uniqueness: ${check.ErrorMessage ?? 'unknown error'}`
            );
        }
        if (check.Results.length === 0) {
            return candidate;
        }
    }
    throw new MeetingProviderOperationError(
        'PROVIDER_ERROR',
        'Unable to allocate a unique MJ Meet dial-in PIN after maximum collision retries.'
    );
}

/**
 * Native MemberJunction meeting provider (`MJ: Meeting Providers.Code = 'MJMeet'`).
 *
 * Operates directly on Core `MJ: Meetings` under the calling `contextUser` with zero external
 * OAuth tokens or connected accounts (`RequiresProviderCredentials === false`). Defaults access
 * to `AuthenticatedOnly`, rejects unhashed `Passcode` policies, allocates server-generated unique
 * dial-in PINs, writes Host + Attendee `MJ: Meeting Participants` rows, and formats `/meet/<JoinCode>`
 * join URLs plus one-tap `tel:+1...,,PIN#` dial-in strings.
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
        const accessPolicy = input.AccessPolicy ?? config.defaultAccessPolicy ?? 'AuthenticatedOnly';
        this.assertSupportedAccessPolicy(accessPolicy);

        const allowDialIn = input.AllowPhoneDialIn ?? config.defaultAllowPhoneDialIn ?? false;
        const dialIn = allowDialIn
            ? await this.allocateDialIn(input.DialInPhoneNumberID, contextUser, md)
            : null;
        const joinCode = await GenerateUniqueMJMeetJoinCode(contextUser, md);

        const meeting = await this.createAndSaveMeetingEntity(
            input,
            config,
            accessPolicy,
            allowDialIn,
            dialIn,
            joinCode,
            contextUser,
            md
        );

        await this.persistHostParticipantOrRollback(meeting, contextUser, md);
        await this.persistAttendeeParticipants(meeting, input.Attendees, contextUser, md);

        const baseUrl = input.BaseUrl ?? config.publicBaseUrl ?? null;
        const joinUrl = FormatMJMeetJoinUrl(joinCode, baseUrl);
        const dialInPhone = allowDialIn
            ? dialIn?.PhoneNumber ?? meeting.DialInPhoneNumber ?? input.DialInPhoneNumber ?? null
            : null;
        const dialInCode = allowDialIn ? dialIn?.DialInCode ?? meeting.DialInCode ?? null : null;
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
            ? FormatMJMeetJoinUrl(joinCode, config.publicBaseUrl)
            : FormatMJMeetJoinUrl(meeting.ID, config.publicBaseUrl);
        const dialInTelUri = meeting.AllowPhoneDialIn
            ? FormatMJMeetDialInTelUri(meeting.DialInPhoneNumber, meeting.DialInCode)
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

        if (input.AccessPolicy && input.AccessPolicy !== meeting.AccessPolicy) {
            this.assertSupportedAccessPolicy(input.AccessPolicy);
            meeting.AccessPolicy = input.AccessPolicy;
        }

        meeting.Title = input.Title;
        meeting.Description = input.Description || null;
        meeting.ScheduledStartAt = input.StartsAt;
        meeting.ScheduledEndAt = input.EndsAt;
        if (input.WaitingRoomEnabled !== null) {
            meeting.WaitingRoomEnabled = input.WaitingRoomEnabled;
        }
        if (input.RecordingPolicy) {
            meeting.RecordingPolicy = input.RecordingPolicy;
        }

        await this.applyDialInUpdate(meeting, input, contextUser, md);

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

    private assertSupportedAccessPolicy(policy: MJMeetingEntity['AccessPolicy']): void {
        if (policy === 'Passcode') {
            throw new MeetingProviderOperationError(
                'INVALID_INPUT',
                "MJMeetProvider does not accept AccessPolicy 'Passcode' without a hashed passcode. Use the MJ Meet scheduling API to create passcode-protected meetings."
            );
        }
    }

    private async createAndSaveMeetingEntity(
        input: NormalizedPlatformMeetingInput,
        config: MJMeetProviderConfig,
        accessPolicy: MJMeetingEntity['AccessPolicy'],
        allowDialIn: boolean,
        dialIn: ResolvedDialInAllocation | null,
        joinCode: string,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<MJMeetingEntity> {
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
        meeting.AccessPolicy = accessPolicy;
        meeting.WaitingRoomEnabled =
            input.WaitingRoomEnabled ?? config.defaultWaitingRoomEnabled ?? false;
        meeting.RecordingPolicy = input.RecordingPolicy ?? config.defaultRecordingPolicy ?? 'Allowed';
        meeting.AllowPhoneDialIn = allowDialIn;
        meeting.DialInPhoneNumberID = allowDialIn && dialIn ? dialIn.PhoneNumberID : null;
        meeting.DialInCode = allowDialIn && dialIn ? dialIn.DialInCode : null;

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
        return meeting;
    }

    private async applyDialInUpdate(
        meeting: MJMeetingEntity,
        input: NormalizedPlatformMeetingInput,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<void> {
        const nextAllowDialIn =
            input.AllowPhoneDialIn !== null ? input.AllowPhoneDialIn : meeting.AllowPhoneDialIn;

        if (!nextAllowDialIn) {
            meeting.AllowPhoneDialIn = false;
            meeting.DialInPhoneNumberID = null;
            meeting.DialInCode = null;
            return;
        }

        const requestedPhoneId = input.DialInPhoneNumberID?.trim() || null;
        const phoneChanged =
            Boolean(requestedPhoneId) &&
            !UUIDsEqual(requestedPhoneId ?? '', meeting.DialInPhoneNumberID ?? '');
        const needsNewPin = !meeting.AllowPhoneDialIn || !meeting.DialInCode || phoneChanged;

        if (needsNewPin) {
            const targetPhoneId = requestedPhoneId ?? meeting.DialInPhoneNumberID ?? null;
            const allocated = await this.allocateDialIn(targetPhoneId, contextUser, md);
            meeting.AllowPhoneDialIn = true;
            meeting.DialInPhoneNumberID = allocated.PhoneNumberID;
            meeting.DialInCode = allocated.DialInCode;
        }
    }

    private async allocateDialIn(
        requestedPhoneNumberId: string | null,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<ResolvedDialInAllocation> {
        const phone = await this.resolveActivePhoneNumber(requestedPhoneNumberId, contextUser, md);
        if (!phone) {
            throw new MeetingProviderOperationError(
                'NOT_CONFIGURED',
                requestedPhoneNumberId
                    ? `Cannot enable phone dial-in: active phone number '${requestedPhoneNumberId}' was not found.`
                    : 'Cannot enable phone dial-in: no active phone numbers are configured in MJ: Phone Numbers.'
            );
        }
        const dialInCode = await GenerateUniqueMJMeetDialInCode(phone.ID, contextUser, md);
        return {
            PhoneNumberID: phone.ID,
            PhoneNumber: phone.Number?.trim() || null,
            DialInCode: dialInCode,
        };
    }

    private async resolveActivePhoneNumber(
        requestedPhoneNumberId: string | null,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<Pick<MJPhoneNumberEntity, 'ID' | 'Number'> | null> {
        const rv = RunView.FromMetadataProvider(md);
        const filter = requestedPhoneNumberId
            ? `ID = '${EscapeSQLString(requestedPhoneNumberId)}' AND Status = 'Active'`
            : "Status = 'Active'";
        const res = await rv.RunView<Pick<MJPhoneNumberEntity, 'ID' | 'Number'>>(
            {
                EntityName: PHONE_NUMBERS_ENTITY_NAME,
                ExtraFilter: filter,
                OrderBy: '__mj_CreatedAt ASC',
                Fields: ['ID', 'Number'],
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success || res.Results.length === 0) {
            return null;
        }
        return res.Results[0];
    }

    private async persistHostParticipantOrRollback(
        meeting: MJMeetingEntity,
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<void> {
        const hostParticipant = await md.GetEntityObject<MJMeetingParticipantEntity>(
            MEETING_PARTICIPANTS_ENTITY_NAME,
            contextUser
        );
        hostParticipant.NewRecord();
        hostParticipant.MeetingID = meeting.ID;
        hostParticipant.UserID = contextUser.ID;
        hostParticipant.Role = 'Host';
        hostParticipant.InviteStatus = 'Accepted';

        const saved = await hostParticipant.Save().catch((err) => {
            LogError(
                `MJMeetProvider: host participant save threw for meeting '${meeting.ID}': ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
            return false;
        });

        if (!saved) {
            if (typeof meeting.Delete === 'function') {
                await meeting.Delete().catch(() => undefined);
            }
            throw new MeetingProviderOperationError(
                'PROVIDER_ERROR',
                `Failed to persist host participant for MJ Meet '${meeting.ID}': ${
                    hostParticipant.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
        }
    }

    private async persistAttendeeParticipants(
        meeting: MJMeetingEntity,
        attendees: readonly PlatformMeetingAttendee[],
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<void> {
        const deduped = this.deduplicateAttendees(attendees, contextUser.Email);
        if (deduped.length === 0) {
            return;
        }

        const userIdsByEmail = await this.lookupUserIdsByEmails(
            deduped.map((a) => a.Email),
            contextUser,
            md
        );

        for (const attendee of deduped) {
            const matchedUserId = userIdsByEmail.get(attendee.Email.toLowerCase()) ?? null;
            if (matchedUserId && UUIDsEqual(matchedUserId, contextUser.ID)) {
                continue;
            }
            const participant = await md.GetEntityObject<MJMeetingParticipantEntity>(
                MEETING_PARTICIPANTS_ENTITY_NAME,
                contextUser
            );
            participant.NewRecord();
            participant.MeetingID = meeting.ID;
            if (matchedUserId) {
                participant.UserID = matchedUserId;
            } else {
                participant.ExternalEmail = attendee.Email;
                participant.ExternalName = attendee.FullName ?? null;
            }
            participant.Role = 'Attendee';
            participant.InviteStatus = 'Invited';

            const saved = await participant.Save().catch((err) => {
                LogError(
                    `MJMeetProvider: attendee participant save threw for meeting '${meeting.ID}': ${
                        err instanceof Error ? err.message : String(err)
                    }`
                );
                return false;
            });
            if (!saved) {
                LogError(
                    `MJMeetProvider: failed to persist attendee '${attendee.Email}' for meeting '${meeting.ID}': ${
                        participant.LatestResult?.CompleteMessage ?? 'unknown error'
                    }`
                );
            }
        }
    }

    private deduplicateAttendees(
        attendees: readonly PlatformMeetingAttendee[],
        hostEmail: string | null | undefined
    ): PlatformMeetingAttendee[] {
        const hostLower = hostEmail?.trim().toLowerCase() || '';
        const seen = new Set<string>();
        const result: PlatformMeetingAttendee[] = [];
        for (const attendee of attendees) {
            const email = attendee?.Email?.trim() ?? '';
            if (!email) {
                continue;
            }
            const lower = email.toLowerCase();
            if (lower === hostLower || seen.has(lower)) {
                continue;
            }
            seen.add(lower);
            result.push({ Email: email, FullName: attendee.FullName?.trim() || null });
        }
        return result;
    }

    private async lookupUserIdsByEmails(
        emails: readonly string[],
        contextUser: UserInfo,
        md: IMetadataProvider
    ): Promise<Map<string, string>> {
        const map = new Map<string, string>();
        if (emails.length === 0) {
            return map;
        }
        const escapedList = emails
            .map((e) => `'${EscapeSQLString(e.trim().toLowerCase())}'`)
            .join(', ');
        const rv = RunView.FromMetadataProvider(md);
        const res = await rv.RunView<Pick<MJUserEntity, 'ID' | 'Email'>>(
            {
                EntityName: USERS_ENTITY_NAME,
                ExtraFilter: `LOWER(Email) IN (${escapedList})`,
                Fields: ['ID', 'Email'],
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success) {
            return map;
        }
        for (const row of res.Results) {
            const emailLower = row.Email?.trim().toLowerCase();
            if (emailLower && row.ID) {
                map.set(emailLower, row.ID);
            }
        }
        return map;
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
    const telUri = FormatMJMeetDialInTelUri(phoneNumber, pin);
    if (!telUri) {
        return null;
    }
    const display = FormatMJMeetDialInDisplay(phoneNumber, pin);
    return display ? `${display} (${telUri})` : telUri;
}
