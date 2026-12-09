/**
 * @module @memberjunction/messaging-adapters
 * @description Saves the main Teams bot from the environment settings once.
 */

import { LogError, LogStatus } from '@memberjunction/core';
import type { MessagingAdapterSettings } from '../base/types.js';
import type { TeamsBotSources } from './TeamsBotHost.js';
import { IMPORTED_MAIN_BOT_NAME } from '@memberjunction/core-entities';
import { ReadEnvBotLogin, type EnvBotValues } from './teams-bot-settings.js';

/**
 * Saves the main bot record and its credential from `MicrosoftAppId`/`MicrosoftAppPassword` (or
 * `MICROSOFT_APP_ID`/`MICROSOFT_APP_PASSWORD`) when no Teams main bot record exists.
 * A failed save is logged with no secret; no main bot runs until one is added.
 */
export async function ImportMainBotOnce(
    settings: MessagingAdapterSettings,
    env: EnvBotValues,
    sources: Pick<TeamsBotSources, 'LoadBots' | 'SaveImportedMainBot'>,
): Promise<void> {
    if (sources.LoadBots().some((bot) => !bot.AgentID)) {
        return;
    }
    const login = ReadEnvBotLogin(settings, env);
    if (!login) {
        return;
    }
    try {
        await sources.SaveImportedMainBot(login);
        LogStatus(`Teams: saved the main app "${IMPORTED_MAIN_BOT_NAME}" from the app ID and secret settings. You can now remove MicrosoftAppId, MicrosoftAppPassword and MicrosoftAppTenantId (or MICROSOFT_APP_ID, MICROSOFT_APP_PASSWORD and MICROSOFT_APP_TENANT_ID).`);
    } catch (error) {
        LogError(`Teams: could not save the main app from the app ID and secret settings. No main app runs until one is added in Agent Relay: ${error instanceof Error ? error.message : String(error)}`);
    }
}
