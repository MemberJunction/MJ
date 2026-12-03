/**
 * @module @memberjunction/messaging-adapters
 * @description Saves the main Teams bot from the environment settings once.
 */

import { LogStatus, LogWarning } from '@memberjunction/core';
import type { MessagingAdapterSettings } from '../base/types.js';
import type { TeamsBotSources } from './TeamsBotHost.js';
import { ReadEnvBotLogin, type BotLogin, type EnvBotValues } from './teams-bot-settings.js';

/**
 * Saves the main bot record and its credential from `MicrosoftAppId`/`MicrosoftAppPassword` (or
 * `MICROSOFT_APP_ID`/`MICROSOFT_APP_PASSWORD`) when no Teams main bot record exists.
 * @returns The env login when the save failed, so this run can use it directly; else null.
 */
export async function ImportMainBotOnce(
    settings: MessagingAdapterSettings,
    env: EnvBotValues,
    sources: Pick<TeamsBotSources, 'LoadBots' | 'SaveImportedMainBot'>,
): Promise<BotLogin | null> {
    if (sources.LoadBots().some((bot) => !bot.AgentID)) {
        return null;
    }
    const login = ReadEnvBotLogin(settings, env);
    if (!login) {
        return null;
    }
    try {
        await sources.SaveImportedMainBot(login);
        LogStatus('Teams: saved the main bot "MJ Bot" from the app ID and secret settings. You can now remove MicrosoftAppId, MicrosoftAppPassword and MicrosoftAppTenantId (or MICROSOFT_APP_ID, MICROSOFT_APP_PASSWORD and MICROSOFT_APP_TENANT_ID).');
        return null;
    } catch (error) {
        LogWarning(`Teams: could not save the main bot from the app ID and secret settings, so this run uses them directly: ${error instanceof Error ? error.message : String(error)}`);
        return login;
    }
}
