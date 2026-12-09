/**
 * @module @memberjunction/messaging-adapters
 * @description Durable storage for Teams DM conversation references, so the bot can message a
 * user first after a restart or from another server.
 */

import { ConversationReference } from 'botbuilder';
import { IMetadataProvider, IRunViewProvider, LogError, Metadata, RunView, UserInfo } from '@memberjunction/core';
import { MJUserSettingEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';

/** Saves and loads the reference to a user's Teams DM with the bot. */
export interface TeamsConversationReferenceStore {
    /** Returns the user's saved DM reference, or `null` when there is none. */
    Load(user: UserInfo): Promise<Partial<ConversationReference> | null>;
    /** Saves the user's DM reference. Returns `false` when the save fails. */
    Save(user: UserInfo, reference: Partial<ConversationReference>): Promise<boolean>;
    /** Deletes the user's DM reference. Returns `true` when none is left, `false` when the delete fails. */
    Delete(user: UserInfo): Promise<boolean>;
}

/**
 * Keeps each user's Teams DM reference in `MJ: User Settings`, one setting per user and bot,
 * read and written as that user.
 */
export class UserSettingsConversationReferenceStore implements TeamsConversationReferenceStore {
    private readonly settingKey: string;

    /**
     * @param botAppId - Microsoft App ID of the bot. Each bot has its own DM conversations.
     * @param provider - Data provider to use. Defaults to the process default provider.
     */
    constructor(botAppId: string, private readonly provider?: IMetadataProvider & IRunViewProvider) {
        this.settingKey = `mj.teams.dmConversationReference.${botAppId.trim().toLowerCase()}`;
    }

    public async Load(user: UserInfo): Promise<Partial<ConversationReference> | null> {
        try {
            const setting = await this.findSetting(user);
            return setting?.Value ? JSON.parse(setting.Value) as Partial<ConversationReference> : null;
        } catch (error) {
            LogError(`Teams: could not load the DM conversation reference for user ${user.ID}`, undefined, error);
            return null;
        }
    }

    public async Save(user: UserInfo, reference: Partial<ConversationReference>): Promise<boolean> {
        try {
            const value = JSON.stringify(reference);
            const setting = await this.findSetting(user) ?? await this.newSetting(user);
            if (setting.IsSaved && setting.Value === value) {
                return true;
            }
            setting.Value = value;
            const saved = await setting.Save();
            if (!saved) {
                LogError(`Teams: could not save the DM conversation reference for user ${user.ID}: ${setting.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            return saved;
        } catch (error) {
            LogError(`Teams: could not save the DM conversation reference for user ${user.ID}`, undefined, error);
            return false;
        }
    }

    public async Delete(user: UserInfo): Promise<boolean> {
        try {
            const setting = await this.findSetting(user);
            if (!setting) {
                return true;
            }
            const deleted = await setting.Delete();
            if (!deleted) {
                LogError(`Teams: could not delete the DM conversation reference for user ${user.ID}: ${setting.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            return deleted;
        } catch (error) {
            LogError(`Teams: could not delete the DM conversation reference for user ${user.ID}`, undefined, error);
            return false;
        }
    }

    /** Finds the user's setting. Throws when the lookup fails, so a failed read never creates a duplicate. */
    private async findSetting(user: UserInfo): Promise<MJUserSettingEntity | null> {
        const result = await new RunView(this.provider ?? null).RunView<MJUserSettingEntity>({
            EntityName: 'MJ: User Settings',
            ExtraFilter: `UserID='${EscapeSQLString(user.ID)}' AND Setting='${EscapeSQLString(this.settingKey)}'`,
            ResultType: 'entity_object',
        }, user);
        if (!result.Success) {
            throw new Error(result.ErrorMessage ?? 'User Settings lookup failed');
        }
        return result.Results[0] ?? null;
    }

    private async newSetting(user: UserInfo): Promise<MJUserSettingEntity> {
        const md = this.provider ?? Metadata.Provider;
        const setting = await md.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', user);
        setting.NewRecord();
        setting.UserID = user.ID;
        setting.Setting = this.settingKey;
        return setting;
    }
}
