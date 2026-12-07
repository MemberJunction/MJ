import { BuildValidatedHostRecordWhereClause, EntityInfo, IMetadataProvider, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    MJNotetakerSessionEntity,
    MJNotetakerSessionParticipantEntity,
    MJNotetakerTemplateEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    NOTETAKER_PARTICIPANT_ENTITY,
    NOTETAKER_SESSION_ENTITY,
    NOTETAKER_TEMPLATE_ENTITY,
    NotetakerPolicyError,
    type NotetakerInitialParticipant,
    type NotetakerLoadedTemplate,
} from './notetaker-types';

/** Maximum positive client clock skew (5 minutes) permitted for DisclosurePostedAt and shard RecordedAt relative to server time (F26). */
export const MAX_NOTETAKER_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
/** Maximum past age (24 hours) permitted for client-reported DisclosurePostedAt before session start (F26). */
export const MAX_NOTETAKER_DISCLOSURE_PAST_AGE_MS = 24 * 60 * 60 * 1000;
/** Maximum past age (7 days) permitted for offline mobile recording shards synced after reconnect (F26). */
export const MAX_NOTETAKER_SHARD_PAST_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Maximum temporary audio retention horizon (90 days) so `Retain Temporarily` cannot pin raw audio indefinitely. */
export const MAX_NOTETAKER_TEMP_AUDIO_RETENTION_DAYS = 90;
/** Milliseconds in one day (24 * 60 * 60 * 1000) for temporary audio retention bounds. */
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

const CALENDAR_EVENT_LINK_ENTITY = 'MJ: Calendar Event Links';
const UNIFIED_SESSION_ACCESS_ERROR = 'Notetaker session was not found or caller is not authorized to access it.';

/**
 * Validates and bounds a client-supplied timestamp against server time (F26):
 * - Rejects timestamps beyond {@link MAX_NOTETAKER_FUTURE_CLOCK_SKEW_MS} in the future.
 * - Rejects timestamps older than `maxPastAgeMs`.
 * - Clamps minor positive clock skew (`serverNow < clientTimestamp <= serverNow + skew`) to `serverNow`.
 */
export function ValidateAndBoundNotetakerTimestamp(
    clientTimestamp: Date,
    serverNow: Date,
    maxPastAgeMs: number,
    fieldName: 'DisclosurePostedAt' | 'RecordedAt'
): Date {
    const clientMs = clientTimestamp.getTime();
    const serverMs = serverNow.getTime();
    if (!Number.isFinite(clientMs) || !Number.isFinite(serverMs)) {
        throw new NotetakerPolicyError('DISCLOSURE_REQUIRED', `${fieldName} must be a valid timestamp.`);
    }
    if (clientMs > serverMs + MAX_NOTETAKER_FUTURE_CLOCK_SKEW_MS) {
        throw new NotetakerPolicyError(
            'DISCLOSURE_REQUIRED',
            `${fieldName} exceeds maximum allowed future clock skew relative to server time.`
        );
    }
    if (clientMs < serverMs - maxPastAgeMs) {
        throw new NotetakerPolicyError(
            'DISCLOSURE_REQUIRED',
            `${fieldName} is older than the maximum permitted server age window.`
        );
    }
    return clientMs > serverMs ? serverNow : clientTimestamp;
}

/**
 * Validates `AudioDeleteAfterAt` for `Retain Temporarily` sessions so callers cannot set an
 * already-expired timestamp or pin raw audio indefinitely beyond {@link MAX_NOTETAKER_TEMP_AUDIO_RETENTION_DAYS}.
 */
export function ValidateNotetakerAudioDeleteAfterAt(audioDeleteAfterAt: Date, serverNow: Date): Date {
    const deleteMs = audioDeleteAfterAt.getTime();
    const nowMs = serverNow.getTime();
    if (!Number.isFinite(deleteMs) || deleteMs <= nowMs) {
        throw new NotetakerPolicyError(
            'INVALID_STATE',
            'AudioDeleteAfterAt must be a valid future timestamp.'
        );
    }
    const maxAllowedMs = nowMs + MAX_NOTETAKER_TEMP_AUDIO_RETENTION_DAYS * MILLISECONDS_PER_DAY;
    if (deleteMs > maxAllowedMs) {
        throw new NotetakerPolicyError(
            'INVALID_STATE',
            `AudioDeleteAfterAt cannot exceed ${MAX_NOTETAKER_TEMP_AUDIO_RETENTION_DAYS} days from session start.`
        );
    }
    return audioDeleteAfterAt;
}

/**
 * Parses `hostRecordId` strictly against `entityInfo.PrimaryKeys` via the shared `@memberjunction/core`
 * helper using server-metadata primary-key column names and escaped/typed values (F25).
 */
export function BuildValidatedHostRecordFilter(
    entityInfo: EntityInfo,
    hostRecordId: string,
    quoteIdentifier?: (name: string) => string
): string | null {
    return BuildValidatedHostRecordWhereClause(entityInfo, hostRecordId, quoteIdentifier);
}

/**
 * Verifies fail-closed that `contextUser` has Read permission on the specified
 * `(HostEntityID, HostRecordID)` record before linking a notetaker session or transcript (F25).
 */
export async function VerifyNotetakerCallerCanReadHostRecord(
    provider: IMetadataProvider,
    hostEntityId: string | null,
    hostRecordId: string | null,
    contextUser: UserInfo
): Promise<void> {
    if (!hostEntityId && !hostRecordId) {
        return;
    }
    if (!hostEntityId || !hostRecordId) {
        throw new NotetakerPolicyError(
            'UNAUTHORIZED',
            'HostEntityID and HostRecordID must both be provided when linking a notetaker session to a host record.'
        );
    }
    if (!IsValidUUID(hostEntityId)) {
        throw new NotetakerPolicyError('UNAUTHORIZED', 'HostEntityID must be a valid UUID.');
    }
    if (!contextUser || !contextUser.ID?.trim()) {
        throw new NotetakerPolicyError(
            'UNAUTHORIZED',
            'Authenticated user context is required to verify Read access on the host record.'
        );
    }
    if (WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        return;
    }

    const entityInfo =
        typeof provider.EntityByID === 'function'
            ? provider.EntityByID(hostEntityId)
            : (provider.Entities ?? []).find((e) => UUIDsEqual(e.ID, hostEntityId));
    if (!entityInfo || typeof entityInfo.GetUserPermisions !== 'function') {
        throw new NotetakerPolicyError(
            'UNAUTHORIZED',
            'Target host entity was not found or cannot be verified for caller Read access.'
        );
    }

    const perms = entityInfo.GetUserPermisions(contextUser);
    if (!perms?.CanRead) {
        throw new NotetakerPolicyError(
            'UNAUTHORIZED',
            `Caller lacks Read permission on host entity '${entityInfo.Name}'.`
        );
    }

    const maybeQuoter = provider as { QuoteIdentifier?: (name: string) => string };
    const quoteIdentifier =
        typeof maybeQuoter.QuoteIdentifier === 'function'
            ? (name: string) => maybeQuoter.QuoteIdentifier!(name)
            : undefined;
    const extraFilter = BuildValidatedHostRecordFilter(entityInfo, hostRecordId, quoteIdentifier);
    if (!extraFilter) {
        throw new NotetakerPolicyError(
            'UNAUTHORIZED',
            'HostRecordID does not match the primary key structure of the target host entity.'
        );
    }

    const pkFieldNames = entityInfo.PrimaryKeys.map((pk) => pk.Name);
    const rv = RunView.FromMetadataProvider(provider);
    const check = await rv.RunView(
        {
            EntityName: entityInfo.Name,
            ExtraFilter: extraFilter,
            Fields: pkFieldNames.length > 0 ? pkFieldNames : undefined,
            MaxRows: 1,
            ResultType: 'simple',
        },
        contextUser
    );
    if (!check.Success || check.Results.length === 0) {
        throw new NotetakerPolicyError(
            'UNAUTHORIZED',
            `Caller cannot read the specified host record on '${entityInfo.Name}'.`
        );
    }
}

/**
 * Verifies fail-closed that `contextUser` can read the supplied `CalendarEventLinkID` before
 * associating it with a notetaker session (F25).
 */
export async function VerifyNotetakerCallerCanReadCalendarEventLink(
    provider: IMetadataProvider,
    calendarEventLinkId: string | null | undefined,
    contextUser: UserInfo
): Promise<void> {
    const trimmed = calendarEventLinkId?.trim();
    if (!trimmed) {
        return;
    }
    if (!IsValidUUID(trimmed)) {
        throw new NotetakerPolicyError('UNAUTHORIZED', 'CalendarEventLinkID must be a valid UUID.');
    }
    if (WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        return;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const check = await rv.RunView(
        {
            EntityName: CALENDAR_EVENT_LINK_ENTITY,
            ExtraFilter: `ID = '${EscapeSQLString(trimmed)}'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
        },
        contextUser
    );
    if (!check.Success || check.Results.length === 0) {
        throw new NotetakerPolicyError(
            'UNAUTHORIZED',
            'Caller cannot read the specified CalendarEventLink record.'
        );
    }
}

/**
 * Loads a `MJ: Notetaker Sessions` record under `systemUser` and enforces that `contextUser`
 * owns it (or is System).
 */
export async function LoadOwnedNotetakerSession(
    provider: IMetadataProvider,
    sessionId: string,
    contextUser: UserInfo,
    systemUser: UserInfo
): Promise<MJNotetakerSessionEntity> {
    if (!IsValidUUID(sessionId)) {
        throw new NotetakerPolicyError('UNAUTHORIZED', UNIFIED_SESSION_ACCESS_ERROR);
    }
    const session = await provider.GetEntityObject<MJNotetakerSessionEntity>(NOTETAKER_SESSION_ENTITY, systemUser);
    if (!(await session.Load(sessionId))) {
        throw new NotetakerPolicyError('UNAUTHORIZED', UNIFIED_SESSION_ACCESS_ERROR);
    }
    const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
    if (!isSystem && !UUIDsEqual(session.OwnerUserID, contextUser.ID)) {
        throw new NotetakerPolicyError('UNAUTHORIZED', UNIFIED_SESSION_ACCESS_ERROR);
    }
    return session;
}

/**
 * Loads a `MJ: Notetaker Templates` record strictly under `contextUser` (respecting RLS/permissions).
 */
export async function LoadReadableNotetakerTemplate(
    provider: IMetadataProvider,
    templateId: string,
    contextUser: UserInfo
): Promise<NotetakerLoadedTemplate | null> {
    if (!IsValidUUID(templateId)) {
        return null;
    }
    const tpl = await provider.GetEntityObject<MJNotetakerTemplateEntity>(NOTETAKER_TEMPLATE_ENTITY, contextUser);
    return (await tpl.Load(templateId)) ? tpl : null;
}

/**
 * Validates caller Read access on all initial participant polymorphic `(ParticipantEntityID, ParticipantRecordID)`
 * links BEFORE the session is saved as `'Recording'`, ensuring a refused participant never leaves an
 * orphaned `'Recording'` session behind.
 */
export async function ValidateInitialNotetakerParticipants(
    provider: IMetadataProvider,
    participants: ReadonlyArray<NotetakerInitialParticipant>,
    contextUser: UserInfo
): Promise<void> {
    for (const participant of participants) {
        const pEntityId = participant.ParticipantEntityID?.trim() || null;
        const pRecordId = participant.ParticipantRecordID?.trim() || null;
        if (pEntityId || pRecordId) {
            await VerifyNotetakerCallerCanReadHostRecord(provider, pEntityId, pRecordId, contextUser);
        }
    }
}

/**
 * Persists pre-validated initial participants for a newly started `MJ: Notetaker Sessions` record.
 */
export async function PersistInitialNotetakerParticipants(
    provider: IMetadataProvider,
    sessionId: string,
    participants: ReadonlyArray<NotetakerInitialParticipant>,
    contextUser: UserInfo,
    systemUser: UserInfo
): Promise<void> {
    await ValidateInitialNotetakerParticipants(provider, participants, contextUser);
    for (const participant of participants) {
        const pEntityId = participant.ParticipantEntityID?.trim() || null;
        const pRecordId = participant.ParticipantRecordID?.trim() || null;
        const row = await provider.GetEntityObject<MJNotetakerSessionParticipantEntity>(
            NOTETAKER_PARTICIPANT_ENTITY,
            systemUser
        );
        row.NotetakerSessionID = sessionId;
        row.DisplayName = participant.DisplayName.trim() || 'Participant';
        row.Email = participant.Email ?? null;
        row.UserID = participant.UserID ?? null;
        row.ParticipantEntityID = pEntityId;
        row.ParticipantRecordID = pRecordId;
        row.Role = participant.Role ?? 'Attendee';
        row.CanRead = Boolean(participant.CanRead);
        if (!(await row.Save())) {
            throw new Error(
                `Failed to save participant '${row.DisplayName}': ${row.LatestResult?.CompleteMessage || row.LatestResult?.Message || 'Save returned false'}`
            );
        }
    }
}
