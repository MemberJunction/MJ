import { IMetadataProvider, LogError, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import type { MJAuditLogEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { NormalizeUUID } from '@memberjunction/global';

/** Canonical role name granted audited cross-user read access to conversations. */
export const SUPPORT_COMPLIANCE_ROLE_NAME = 'Support & Compliance';

/** Canonical `MJ: Audit Log Types.Name` recorded when a Support & Compliance holder reads another user's conversation. */
export const CONVERSATION_SUPPORT_AUDIT_LOG_TYPE = 'Conversation Support Read';

const AUDIT_LOG_ENTITY = 'MJ: Audit Logs';
const CONVERSATIONS_ENTITY = 'MJ: Conversations';

/**
 * Returns true when `user` holds the `Support & Compliance` role.
 */
export function UserHasSupportComplianceRole(user: UserInfo | null | undefined): boolean {
    if (!user || !Array.isArray(user.UserRoles)) {
        return false;
    }
    const target = SUPPORT_COMPLIANCE_ROLE_NAME.toLowerCase();
    return user.UserRoles.some((ur) => (ur.Role ?? '').trim().toLowerCase() === target);
}

/**
 * Records an `MJ: Audit Logs` entry when a `Support & Compliance` holder exercises cross-user
 * read access to a conversation. Deduplicates per `(user.ID, conversationId)` within a single
 * read batch via `auditedKeys` so a single view read emits one audit entry per conversation.
 *
 * Returns `true` only if the audit record was successfully persisted (or already recorded in
 * this batch); fails closed (`false`) if persistence fails so unaudited compliance reads cannot
 * slip through.
 */
export async function RecordConversationSupportReadAudit(
    provider: IMetadataProvider,
    user: UserInfo,
    conversationId: string,
    ownerUserId: string | null | undefined,
    auditedKeys?: Set<string>
): Promise<boolean> {
    const dedupeKey = `${NormalizeUUID(user.ID)}:${NormalizeUUID(conversationId)}`;
    if (auditedKeys?.has(dedupeKey)) {
        return true;
    }

    try {
        const writer =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
            UserCache.Instance.GetSystemUser() ??
            user;
        const auditTypes = provider.AuditLogTypes ?? [];
        const targetLower = CONVERSATION_SUPPORT_AUDIT_LOG_TYPE.toLowerCase();
        const auditType =
            auditTypes.find((t) => (t.Name ?? '').trim().toLowerCase() === targetLower) ??
            auditTypes.find((t) => (t.Name ?? '').trim().toLowerCase() === 'record read') ??
            null;

        if (!writer || !auditType || typeof provider.GetEntityObject !== 'function') {
            LogError(
                `Support & Compliance read audit failed: missing writer, audit log type '${CONVERSATION_SUPPORT_AUDIT_LOG_TYPE}', or GetEntityObject for conversation '${conversationId}'.`
            );
            return false;
        }

        const row = await provider.GetEntityObject<MJAuditLogEntity>(AUDIT_LOG_ENTITY, writer);
        row.NewRecord();
        row.UserID = user.ID;
        row.AuditLogTypeID = auditType.ID;
        row.Status = 'Success';
        row.EntityID = provider.EntityByName?.(CONVERSATIONS_ENTITY)?.ID ?? null;
        row.RecordID = conversationId;
        row.Description = `Support & Compliance read access to conversation ${conversationId}`;
        row.Details = JSON.stringify({
            role: SUPPORT_COMPLIANCE_ROLE_NAME,
            conversationId,
            ownerUserId: ownerUserId ?? null,
            readerUserId: user.ID,
        });

        const saved = await row.Save();
        if (!saved) {
            LogError(
                `Support & Compliance read audit save failed for conversation '${conversationId}': ${
                    row.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
            return false;
        }

        auditedKeys?.add(dedupeKey);
        return true;
    } catch (error) {
        LogError(
            `Support & Compliance read audit threw for conversation '${conversationId}': ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return false;
    }
}
