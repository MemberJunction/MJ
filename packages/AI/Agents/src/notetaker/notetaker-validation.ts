import { CompositeKey, EntityFieldInfo, EntityInfo, IMetadataProvider, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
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

const CALENDAR_EVENT_LINK_ENTITY = 'MJ: Calendar Event Links';
const NUMERIC_LITERAL_PATTERN = /^-?\d+(\.\d+)?$/;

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
 * Parses `hostRecordId` strictly against `entityInfo.PrimaryKeys` and builds a safe SQL WHERE
 * clause using ONLY server-metadata column names and escaped/typed values (F25).
 * Returns `null` if the key does not match the entity's primary key structure 1:1.
 */
export function BuildValidatedHostRecordFilter(entityInfo: EntityInfo, hostRecordId: string): string | null {
    const primaryKeys = entityInfo.PrimaryKeys ?? [];
    if (primaryKeys.length === 0) {
        return null;
    }

    const pairs: Array<{ field: EntityFieldInfo; value: string }> = [];
    if (!hostRecordId.includes(CompositeKey.DefaultValueDelimiter)) {
        if (primaryKeys.length !== 1) {
            return null;
        }
        const trimmed = hostRecordId.trim();
        if (!trimmed) {
            return null;
        }
        for (const pk of primaryKeys) {
            pairs.push({ field: pk, value: trimmed });
        }
    } else {
        const pkByLower = new Map<string, EntityFieldInfo>();
        for (const pk of primaryKeys) {
            pkByLower.set(pk.Name.trim().toLowerCase(), pk);
        }
        const segments = hostRecordId.split(CompositeKey.DefaultFieldDelimiter);
        if (segments.length !== primaryKeys.length) {
            return null;
        }
        const seen = new Set<string>();
        for (const seg of segments) {
            const delimIdx = seg.indexOf(CompositeKey.DefaultValueDelimiter);
            if (delimIdx <= 0) {
                return null;
            }
            const rawName = seg.slice(0, delimIdx).trim().toLowerCase();
            const rawValue = seg.slice(delimIdx + 1).trim();
            if (!rawValue || seen.has(rawName)) {
                return null;
            }
            const pkField = pkByLower.get(rawName);
            if (!pkField) {
                return null;
            }
            seen.add(rawName);
            pairs.push({ field: pkField, value: rawValue });
        }
    }

    if (pairs.length !== primaryKeys.length) {
        return null;
    }

    const predicates: string[] = [];
    for (const { field, value } of pairs) {
        const sqlType = (field.Type ?? '').trim().toLowerCase();
        if (sqlType === 'uniqueidentifier' || sqlType === 'uuid') {
            if (!IsValidUUID(value)) {
                return null;
            }
        }
        if (field.NeedsQuotes === false) {
            if (!NUMERIC_LITERAL_PATTERN.test(value)) {
                return null;
            }
            predicates.push(`${field.Name} = ${value}`);
        } else {
            predicates.push(`${field.Name} = '${EscapeSQLString(value)}'`);
        }
    }

    return predicates.join(' AND ');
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

    const entityInfo = (provider.Entities ?? []).find((e) => UUIDsEqual(e.ID, hostEntityId));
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

    const extraFilter = BuildValidatedHostRecordFilter(entityInfo, hostRecordId);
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
        throw new NotetakerPolicyError('INVALID_STATE', `Invalid NotetakerSession ID '${sessionId}'.`);
    }
    const session = await provider.GetEntityObject<MJNotetakerSessionEntity>(NOTETAKER_SESSION_ENTITY, systemUser);
    if (!(await session.Load(sessionId))) {
        throw new NotetakerPolicyError('INVALID_STATE', `NotetakerSession '${sessionId}' not found.`);
    }
    const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
    if (!isSystem && !UUIDsEqual(session.OwnerUserID, contextUser.ID)) {
        throw new NotetakerPolicyError('UNAUTHORIZED', 'Caller is not the owner of this NotetakerSession.');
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
 * Persists initial participants for a newly started `MJ: Notetaker Sessions` record, verifying
 * caller Read access on any supplied `(ParticipantEntityID, ParticipantRecordID)` polymorphic links.
 */
export async function PersistInitialNotetakerParticipants(
    provider: IMetadataProvider,
    sessionId: string,
    participants: ReadonlyArray<NotetakerInitialParticipant>,
    contextUser: UserInfo,
    systemUser: UserInfo
): Promise<void> {
    for (const participant of participants) {
        const pEntityId = participant.ParticipantEntityID?.trim() || null;
        const pRecordId = participant.ParticipantRecordID?.trim() || null;
        if (pEntityId || pRecordId) {
            await VerifyNotetakerCallerCanReadHostRecord(provider, pEntityId, pRecordId, contextUser);
        }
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
                `Failed to save participant '${row.DisplayName}': ${row.LatestResult?.Message ?? 'Save returned false'}`
            );
        }
    }
}
