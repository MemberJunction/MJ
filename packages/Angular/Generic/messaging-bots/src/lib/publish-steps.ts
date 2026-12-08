import { IsSlackAppID, SLACK_APP_TEXT_LIMITS, SLACK_APP_TOKEN_PREFIX, SLACK_BOT_TOKEN_PREFIX, type MessagingBotsPlatform } from '@memberjunction/core-entities';
import type { MessagingBotFormValues } from './messaging-bot-form';

/**
 * A step of the add panel.
 * Teams: 1 agent, 2 connect, 3 Teams app, 4 install. Slack: 1 agent, 2 Slack app, 3 connect, 4 done.
 */
export type PublishStep = 1 | 2 | 3 | 4;

/** What the user adds: the All agents app or one agent app. */
export type PublishChoice = { Kind: 'Main' } | { Kind: 'Agent'; AgentID: string };

/** The login fields of each platform. Their errors show on the connect step. */
const LOGIN_FIELDS: Record<MessagingBotsPlatform, readonly string[]> = {
    Teams: ['Name', 'AppID', 'TenantID', 'ClientSecret'],
    Slack: ['AppID', 'SigningSecret', 'BotToken', 'AppToken'],
};

/** The connect step of each platform. */
const CONNECT_STEP: Record<MessagingBotsPlatform, PublishStep> = { Teams: 2, Slack: 3 };

/** The app step of each platform. */
const APP_STEP: Record<MessagingBotsPlatform, PublishStep> = { Teams: 3, Slack: 2 };

/** The first step. A given agent skips the choice step. */
export function FirstPublishStep(agentID: string | null | undefined): PublishStep {
    return agentID ? 2 : 1;
}

function filled(value: string): boolean {
    return value.trim().length > 0;
}

function withinLength(value: string, max: number): boolean {
    const length = value.trim().length;
    return length > 0 && length <= max;
}

/** True when the Slack app texts can go in a Slack manifest. */
export function SlackAppTextsValid(values: MessagingBotFormValues): boolean {
    const long = values.FullDescription.trim().length;
    const longValid = long === 0 || (long >= SLACK_APP_TEXT_LIMITS.LongDescriptionMin && long <= SLACK_APP_TEXT_LIMITS.LongDescriptionMax);
    return (
        withinLength(values.ShortName, SLACK_APP_TEXT_LIMITS.AppName) &&
        withinLength(values.ShortDescription, SLACK_APP_TEXT_LIMITS.ShortDescription) &&
        longValid
    );
}

/** True when the Slack login fields are typed and have the Slack formats. */
export function SlackLoginValid(values: MessagingBotFormValues): boolean {
    const appTokenValid = !values.SocketMode || values.AppToken.trim().startsWith(SLACK_APP_TOKEN_PREFIX);
    return (
        IsSlackAppID(values.AppID) &&
        filled(values.SigningSecret) &&
        values.BotToken.trim().startsWith(SLACK_BOT_TOKEN_PREFIX) &&
        appTokenValid
    );
}

/** True when the Teams login fields are typed. */
export function TeamsLoginValid(values: MessagingBotFormValues): boolean {
    return filled(values.AppID) && filled(values.TenantID) && filled(values.ClientSecret);
}

/** True when the user can go on from the step. */
export function CanContinue(
    platform: MessagingBotsPlatform,
    step: PublishStep,
    values: MessagingBotFormValues | null,
    choice: PublishChoice | null = null,
): boolean {
    if (step === 1) {
        return choice !== null;
    }
    if (values === null || step === 4) {
        return false;
    }
    if (step === CONNECT_STEP[platform]) {
        return platform === 'Slack' ? SlackLoginValid(values) : TeamsLoginValid(values);
    }
    return platform === 'Slack' ? SlackAppTextsValid(values) : values.Scopes.length > 0;
}

/** The step that shows the input of an error field. */
export function StepForField(platform: MessagingBotsPlatform, field: string): PublishStep {
    return LOGIN_FIELDS[platform].includes(field) ? CONNECT_STEP[platform] : APP_STEP[platform];
}
