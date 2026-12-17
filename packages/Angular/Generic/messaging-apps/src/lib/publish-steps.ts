import {
    IsSlackAppID,
    SLACK_APP_TEXT_LIMITS,
    SLACK_APP_TOKEN_PREFIX,
    SLACK_BOT_TOKEN_PREFIX,
    SLACK_PROVIDER_NAME,
    TEAMS_PROVIDER_NAME,
    type MessagingAppsPlatform,
} from '@memberjunction/core-entities';
import type { MessagingAppFormValues } from './messaging-app-form';

/**
 * A step of the add panel.
 * Teams: 1 agent, 2 connect, 3 Teams app, 4 install. Slack: 1 agent, 2 Slack app, 3 connect, 4 done.
 */
export type PublishStep = 1 | 2 | 3 | 4;

/** What the user adds: the All agents app or one agent app. */
export type PublishChoice = { Kind: 'AllAgents' } | { Kind: 'Agent'; AgentID: string };

/** The login fields of each platform. Their errors show on the connect step. */
const LOGIN_FIELDS: Record<MessagingAppsPlatform, readonly string[]> = {
    [TEAMS_PROVIDER_NAME]: ['Name', 'ExternalAppID', 'TenantID', 'ClientSecret'],
    [SLACK_PROVIDER_NAME]: ['ExternalAppID', 'SigningSecret', 'BotToken', 'AppToken'],
};

/** The connect step of each platform. */
const CONNECT_STEP: Record<MessagingAppsPlatform, PublishStep> = {
    [TEAMS_PROVIDER_NAME]: 2,
    [SLACK_PROVIDER_NAME]: 3,
};

/** The app step of each platform. */
const APP_STEP: Record<MessagingAppsPlatform, PublishStep> = {
    [TEAMS_PROVIDER_NAME]: 3,
    [SLACK_PROVIDER_NAME]: 2,
};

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
export function SlackAppTextsValid(values: MessagingAppFormValues): boolean {
    const long = values.FullDescription.trim().length;
    const longValid = long === 0 || (long >= SLACK_APP_TEXT_LIMITS.LongDescriptionMin && long <= SLACK_APP_TEXT_LIMITS.LongDescriptionMax);
    return (
        withinLength(values.ShortName, SLACK_APP_TEXT_LIMITS.AppName) &&
        withinLength(values.ShortDescription, SLACK_APP_TEXT_LIMITS.ShortDescription) &&
        longValid
    );
}

/** True when the Slack login fields are typed and have the Slack formats. */
export function SlackLoginValid(values: MessagingAppFormValues): boolean {
    const signingSecretValid = values.SocketMode || filled(values.SigningSecret);
    const appTokenValid = !values.SocketMode || values.AppToken.trim().startsWith(SLACK_APP_TOKEN_PREFIX);
    return (
        IsSlackAppID(values.ExternalAppID) &&
        signingSecretValid &&
        values.BotToken.trim().startsWith(SLACK_BOT_TOKEN_PREFIX) &&
        appTokenValid
    );
}

/** True when the Teams login fields are typed. */
export function TeamsLoginValid(values: MessagingAppFormValues): boolean {
    return filled(values.ExternalAppID) && filled(values.TenantID) && filled(values.ClientSecret);
}

/** True when the user can go on from the step. */
export function CanContinue(
    platform: MessagingAppsPlatform,
    step: PublishStep,
    values: MessagingAppFormValues | null,
    choice: PublishChoice | null = null,
): boolean {
    if (step === 1) {
        return choice !== null;
    }
    if (values === null || step === 4) {
        return false;
    }
    if (step === CONNECT_STEP[platform]) {
        return platform === SLACK_PROVIDER_NAME ? SlackLoginValid(values) : TeamsLoginValid(values);
    }
    return platform === SLACK_PROVIDER_NAME ? SlackAppTextsValid(values) : values.Scopes.length > 0;
}

/** The step that shows the input of an error field. */
export function StepForField(platform: MessagingAppsPlatform, field: string): PublishStep {
    return LOGIN_FIELDS[platform].includes(field) ? CONNECT_STEP[platform] : APP_STEP[platform];
}
