/**
 * @module @memberjunction/messaging-adapters
 * @description Server-written storage for per-user Teams DM conversation references in
 * `MJ: Messaging App User Conversations`, enabling proactive DMs across restarts and servers.
 */

import { ConversationReference } from 'botbuilder';
import { IMetadataProvider, IRunViewProvider, LogError, Metadata, RunView, UserInfo } from '@memberjunction/core';
import { MJMessagingAppUserConversationEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID } from '@memberjunction/global';

const USER_CONVERSATIONS_ENTITY = 'MJ: Messaging App User Conversations';

/** Saves and loads the reference to a user's Teams DM with a MessagingApp. */
export interface TeamsConversationReferenceStore {
    /** Returns the user's active saved DM reference, or `null` when there is none. */
    Load(user: UserInfo): Promise<Partial<ConversationReference> | null>;
    /** Saves or reactivates the user's DM reference. Returns `false` when the save fails. */
    Save(user: UserInfo, reference: Partial<ConversationReference>, platformUserID?: string | null): Promise<boolean>;
    /** Deletes the user's DM reference (for example on app removal). Returns `true` when none is left. */
    Delete(user: UserInfo): Promise<boolean>;
    /** Marks the user's DM conversation as blocked (for example on Teams 403 MessageWritesBlocked). */
    MarkBlocked?(user: UserInfo): Promise<boolean>;
}

/**
 * Stores each user's DM conversation reference for a `MessagingApp` in
 * `MJ: Messaging App User Conversations`, read and written exclusively as the server `contextUser`.
 */
export class MessagingAppUserConversationStore implements TeamsConversationReferenceStore {
    constructor(
        private readonly messagingAppID: string,
        private readonly contextUser: UserInfo,
        private readonly provider?: IMetadataProvider & IRunViewProvider,
    ) {}

    public async Load(user: UserInfo): Promise<Partial<ConversationReference> | null> {
        try {
            const row = await this.findRow(user, true);
            return row?.ConversationReference
                ? JSON.parse(row.ConversationReference) as Partial<ConversationReference>
                : null;
        } catch (error) {
            LogError(`Teams: could not load the DM conversation reference for user ${user.ID}`, undefined, error);
            return null;
        }
    }

    public async Save(
        user: UserInfo,
        reference: Partial<ConversationReference>,
        platformUserID?: string | null,
    ): Promise<boolean> {
        try {
            const serialized = JSON.stringify(reference);
            const resolvedPlatformUserID = resolvePlatformUserID(reference, platformUserID);
            const row = await this.findRow(user, false) ?? await this.newRow(user);
            if (
                row.IsSaved &&
                row.Status === 'Active' &&
                row.ConversationReference === serialized &&
                (row.PlatformUserID ?? null) === resolvedPlatformUserID
            ) {
                return true;
            }
            row.ConversationReference = serialized;
            row.PlatformUserID = resolvedPlatformUserID;
            row.Status = 'Active';
            const saved = await row.Save();
            if (!saved) {
                LogError(`Teams: could not save the DM conversation reference for user ${user.ID}: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            return saved;
        } catch (error) {
            LogError(`Teams: could not save the DM conversation reference for user ${user.ID}`, undefined, error);
            return false;
        }
    }

    public async MarkBlocked(user: UserInfo): Promise<boolean> {
        try {
            const row = await this.findRow(user, false);
            if (!row) {
                return true;
            }
            if (row.Status === 'Blocked') {
                return true;
            }
            row.Status = 'Blocked';
            const saved = await row.Save();
            if (!saved) {
                LogError(`Teams: could not mark DM conversation blocked for user ${user.ID}: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            return saved;
        } catch (error) {
            LogError(`Teams: could not mark DM conversation blocked for user ${user.ID}`, undefined, error);
            return false;
        }
    }

    public async Delete(user: UserInfo): Promise<boolean> {
        try {
            const row = await this.findRow(user, false);
            if (!row) {
                return true;
            }
            const deleted = await row.Delete();
            if (!deleted) {
                LogError(`Teams: could not delete the DM conversation reference for user ${user.ID}: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            return deleted;
        } catch (error) {
            LogError(`Teams: could not delete the DM conversation reference for user ${user.ID}`, undefined, error);
            return false;
        }
    }

    /** Finds the user's conversation row for this MessagingApp as the server contextUser. */
    private async findRow(user: UserInfo, activeOnly: boolean): Promise<MJMessagingAppUserConversationEntity | null> {
        const statusClause = activeOnly ? ` AND Status='Active'` : '';
        const result = await new RunView(this.provider ?? null).RunView<MJMessagingAppUserConversationEntity>({
            EntityName: USER_CONVERSATIONS_ENTITY,
            ExtraFilter: `MessagingAppID='${EscapeSQLString(this.messagingAppID)}' AND UserID='${EscapeSQLString(user.ID)}'${statusClause}`,
            ResultType: 'entity_object',
        }, this.contextUser);
        if (!result.Success) {
            throw new Error(result.ErrorMessage ?? 'MessagingAppUserConversation lookup failed');
        }
        return result.Results[0] ?? null;
    }

    private async newRow(user: UserInfo): Promise<MJMessagingAppUserConversationEntity> {
        const md = this.provider ?? Metadata.Provider;
        const row = await md.GetEntityObject<MJMessagingAppUserConversationEntity>(USER_CONVERSATIONS_ENTITY, this.contextUser);
        row.NewRecord();
        row.MessagingAppID = this.messagingAppID;
        row.UserID = user.ID;
        row.Status = 'Active';
        return row;
    }
}

/**
 * Returns the distinct active `MessagingAppID`s that have an active DM conversation row for `user`.
 */
export async function FindActiveMessagingAppIDsForUser(
    user: UserInfo,
    contextUser: UserInfo,
    provider?: IRunViewProvider,
): Promise<string[]> {
    try {
        const result = await new RunView(provider ?? null).RunView<{ MessagingAppID: string }>({
            EntityName: USER_CONVERSATIONS_ENTITY,
            ExtraFilter: `UserID='${EscapeSQLString(user.ID)}' AND Status='Active'`,
            Fields: ['MessagingAppID'],
            ResultType: 'simple',
        }, contextUser);
        if (!result.Success) {
            LogError(`Messaging: could not list active DM apps for user ${user.ID}: ${result.ErrorMessage ?? 'unknown error'}`);
            return [];
        }
        const seen = new Set<string>();
        const ids: string[] = [];
        for (const row of result.Results) {
            if (!row.MessagingAppID) {
                continue;
            }
            const key = NormalizeUUID(row.MessagingAppID);
            if (!seen.has(key)) {
                seen.add(key);
                ids.push(row.MessagingAppID);
            }
        }
        return ids;
    } catch (error) {
        LogError(`Messaging: could not list active DM apps for user ${user.ID}`, undefined, error);
        return [];
    }
}

function resolvePlatformUserID(reference: Partial<ConversationReference>, explicit?: string | null): string | null {
    const candidate = explicit?.trim() || reference.user?.aadObjectId?.trim() || reference.user?.id?.trim();
    return candidate || null;
}
