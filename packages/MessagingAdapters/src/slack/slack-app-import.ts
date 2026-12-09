/**
 * @module @memberjunction/messaging-adapters
 * @description Saves the Slack All agents app from the extension settings once.
 */

import { LogError, LogStatus } from '@memberjunction/core';
import { IMPORTED_MAIN_BOT_NAME, ReadSlackAppLogin, type FetchFunction } from '@memberjunction/core-entities';
import type { MessagingAdapterSettings } from '../base/types.js';
import type { ImportedSlackApp, SlackAppSources } from './SlackAppHost.js';

/** Environment variables that can hold the All agents app's login. */
export interface EnvSlackValues {
    SLACK_BOT_TOKEN?: string;
    SLACK_SIGNING_SECRET?: string;
    SLACK_APP_TOKEN?: string;
}

/**
 * The login from the settings, else from the environment. Null when the bot token or signing secret is
 * missing, or when `ConnectionMode` is `socket` and the app-level token is missing (this logs an error).
 */
function readSettingsLogin(settings: MessagingAdapterSettings, env: EnvSlackValues): Omit<ImportedSlackApp, 'AppID'> | null {
    const botToken = settings.BotToken?.trim() || env.SLACK_BOT_TOKEN?.trim() || '';
    const signingSecret = settings.SigningSecret?.trim() || env.SLACK_SIGNING_SECRET?.trim() || '';
    if (!botToken || !signingSecret) {
        return null;
    }
    const socketMode = settings.ConnectionMode === 'socket';
    const appToken = socketMode ? (settings.AppToken?.trim() || env.SLACK_APP_TOKEN?.trim() || null) : null;
    if (socketMode && !appToken) {
        LogError('Slack: did not save the All agents app from the settings. ConnectionMode is socket, but AppToken (or SLACK_APP_TOKEN) has no app-level token. Add the app-level token, or add the app in Agent Relay');
        return null;
    }
    return { BotToken: botToken, SigningSecret: signingSecret, AppToken: appToken, SocketMode: socketMode };
}

/**
 * Saves the All agents app and its credential from `BotToken`/`SigningSecret`/`AppToken` (or
 * `SLACK_BOT_TOKEN`/`SLACK_SIGNING_SECRET`/`SLACK_APP_TOKEN`) when no Slack row has a null `AgentID`.
 * The App ID comes from Slack (`auth.test`, then `bots.info`). A failure is logged with no secret;
 * no All agents app runs until one is added.
 */
export async function ImportMainSlackAppOnce(
    settings: MessagingAdapterSettings,
    env: EnvSlackValues,
    sources: Pick<SlackAppSources, 'LoadBots' | 'SaveImportedMainApp'>,
    fetchFn: FetchFunction,
): Promise<void> {
    if (sources.LoadBots().some((app) => !app.AgentID)) {
        return;
    }
    const login = readSettingsLogin(settings, env);
    if (!login) {
        return;
    }
    const failure = 'Slack: could not save the All agents app from the bot token and signing secret settings. No All agents app runs until one is added in Agent Relay';
    const slack = await ReadSlackAppLogin(login.BotToken, fetchFn);
    if (!slack.Success) {
        LogError(`${failure}: ${slack.Message}`);
        return;
    }
    try {
        await sources.SaveImportedMainApp({ ...login, AppID: slack.AppID });
        LogStatus(`Slack: saved the All agents app "${IMPORTED_MAIN_BOT_NAME}" from the bot token settings. You can now remove BotToken, SigningSecret and AppToken (or SLACK_BOT_TOKEN, SLACK_SIGNING_SECRET and SLACK_APP_TOKEN).`);
    } catch (error) {
        LogError(`${failure}: ${error instanceof Error ? error.message : String(error)}`);
    }
}
