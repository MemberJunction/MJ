/**
 * @module @memberjunction/core-entities
 * @description Checks a Slack bot token and reads the App ID of its app.
 */

/** The result of a Slack login check. `Message` is a Slack error code or a short reason, never the token. */
export type SlackLoginResult = { Success: true; AppID: string; TeamName: string } | { Success: false; Message: string };

/** The part of `fetch` that the login check uses. */
export type FetchFunction = (url: string, init: { method: string; headers: Record<string, string> }) => Promise<{ json(): Promise<unknown> }>;

const AUTH_TEST_URL = 'https://slack.com/api/auth.test';
const BOTS_INFO_URL = 'https://slack.com/api/bots.info';

interface SlackReply {
    ok?: boolean;
    error?: string;
    bot_id?: string; // case-violation-ok-legacy-back-compat: Slack Web API JSON
    team?: string;
    bot?: { app_id?: string }; // case-violation-ok-legacy-back-compat: Slack Web API JSON
}

/** auth.test, then bots.info: returns the App ID of the bot token's app. */
export async function ReadSlackAppLogin(botToken: string, fetchFn: FetchFunction): Promise<SlackLoginResult> {
    const headers = { Authorization: `Bearer ${botToken}` };
    try {
        const auth = await readReply(fetchFn(AUTH_TEST_URL, { method: 'POST', headers }));
        if (!auth.ok) {
            return { Success: false, Message: auth.error ?? 'Slack did not accept the Bot User OAuth Token.' };
        }
        if (!auth.bot_id) {
            return { Success: false, Message: 'The token is not a Bot User OAuth Token.' };
        }
        const info = await readReply(fetchFn(`${BOTS_INFO_URL}?bot=${encodeURIComponent(auth.bot_id)}`, { method: 'GET', headers }));
        if (!info.ok) {
            return { Success: false, Message: info.error ?? 'Slack did not return the app information.' };
        }
        const appID = info.bot?.app_id;
        return appID
            ? { Success: true, AppID: appID, TeamName: auth.team ?? '' }
            : { Success: false, Message: 'Slack did not return an App ID for the token.' };
    } catch (error) {
        return { Success: false, Message: `Slack could not be reached: ${error instanceof Error ? error.message : String(error)}` };
    }
}

async function readReply(response: Promise<{ json(): Promise<unknown> }>): Promise<SlackReply> {
    const body = await (await response).json();
    return body !== null && typeof body === 'object' ? (body as SlackReply) : {};
}
