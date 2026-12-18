import {
    NormalizeMessagingProviderName,
    SLACK_PROVIDER_NAME,
    TEAMS_PROVIDER_NAME,
    type MessagingAppsPlatform,
} from '@memberjunction/core-entities';
import type { AppRowState } from './app-row-view';

/** The texts that differ between the Teams page and the Slack page. */
export interface PlatformTexts {
    /** The page title. */
    Title: string;
    /** The short platform name, as in "Add to Teams". */
    Name: string;
    /** The line under the page title. */
    HeaderLine: string;
    /** The Font Awesome class of the platform. */
    Icon: string;
    /** The record of one agent on the platform. */
    AppNoun: string;
    AddAgent: string;
    AddToButton: string;
    /** The AI Agent form button when the agent has an app. */
    InPlatform: string;
    RemoveAction: string;
    /** What the remove does, in the edit panel and the remove question. */
    RemoveText: string;
    /** The heading of the agents that have no app on the platform. */
    NotInYet: string;
    /** The text when every agent has an app on the platform. */
    AllAgentsIn: string;
    /** The label of the endpoint base URL in the setup strip. */
    EndpointBaseLabel: string;
    /** The menu label that copies the endpoint of one app. */
    CopyEndpointLabel: string;
    /** The noun of the endpoint of one app, in copy messages and copy button labels. */
    EndpointNoun: string;
    /** The note under the app texts of the edit panel. */
    EditNote: string;
    /** The warning when the server does not run the platform extension. */
    NotSetUp: string;
    OnText: string;
    OffText: string;
    /** The line under `OffText`. */
    OffDetail: string;
    /** The question of the agent step. */
    AgentQuestion: string;
    /** The line under the agent step question. */
    AgentLede: string;
    /** The description of the All agents choice. */
    AllAgentsChoiceText: string;
    /** Where the admin uploads the app icon. Null when MJ puts the icon in the app itself. */
    IconUploadText: string | null;
    /** The labels of the 4 steps of the add panel. */
    StepLabels: readonly [string, string, string, string];
}

/** Normalizes a platform name string (such as `Teams` or `Microsoft Teams`) to a `MessagingAppsPlatform`. */
export function NormalizePlatform(platform: string | null | undefined): MessagingAppsPlatform {
    return NormalizeMessagingProviderName(platform) ?? TEAMS_PROVIDER_NAME;
}

/** The texts of each platform. */
export const PLATFORM_TEXTS: Record<MessagingAppsPlatform, PlatformTexts> = {
    [TEAMS_PROVIDER_NAME]: {
        Title: 'Microsoft Teams',
        Name: 'Teams',
        HeaderLine: 'Put MJ agents in Microsoft Teams. Each agent gets its own Teams app.',
        Icon: 'fa-brands fa-microsoft',
        AppNoun: 'Teams app',
        AddAgent: 'Add an agent to Teams',
        AddToButton: 'Add to Teams',
        InPlatform: 'In Teams',
        RemoveAction: 'Remove from Teams',
        RemoveText: 'Removes the app and its login from MJ. The Azure Bot and the Teams app stay. Remove them there.',
        NotInYet: 'Agents not in Teams yet',
        AllAgentsIn: 'Every active agent has a Teams app.',
        EndpointBaseLabel: 'Messaging endpoint base',
        CopyEndpointLabel: 'Copy endpoint URL',
        EndpointNoun: 'endpoint URL',
        EditNote: 'Teams shows these texts and the icon from the Teams app. After you save, download the Teams app again and upload it to Teams.',
        NotSetUp: 'Teams is not set up in this MJAPI server. Add the TeamsMessagingExtension entry to mj.config.cjs.',
        OnText: 'Teams is on',
        OffText: 'Teams is off',
        OffDetail: 'No Teams app can run in this server.',
        AgentQuestion: 'Which agent goes to Teams?',
        AgentLede: 'The agent gets its own Teams app, with its own name and icon. People chat with it directly.',
        AllAgentsChoiceText: 'One Teams app that answers for all agents.',
        IconUploadText: null,
        StepLabels: ['Agent', 'Connect', 'Teams app', 'Install'],
    },
    [SLACK_PROVIDER_NAME]: {
        Title: 'Slack',
        Name: 'Slack',
        HeaderLine: 'Put MJ agents in Slack. Each agent gets its own Slack app.',
        Icon: 'fa-brands fa-slack',
        AppNoun: 'Slack app',
        AddAgent: 'Add an agent to Slack',
        AddToButton: 'Add to Slack',
        InPlatform: 'In Slack',
        RemoveAction: 'Remove from Slack',
        RemoveText: 'Removes the app and its login from MJ. The Slack app stays in Slack. Delete it at api.slack.com/apps.',
        NotInYet: 'Agents not in Slack yet',
        AllAgentsIn: 'Every active agent has a Slack app.',
        EndpointBaseLabel: 'Request URL base',
        CopyEndpointLabel: 'Copy request URL',
        EndpointNoun: 'request URL',
        EditNote:
            'Slack does not update an app from MJ. To change the name, the description, the URLs or the export files, paste the new manifest in Slack under App Manifest.',
        NotSetUp: 'Slack is not set up in this MJAPI server. Add the SlackMessagingExtension entry to mj.config.cjs.',
        OnText: 'Slack is on',
        OffText: 'Slack is off',
        OffDetail: 'No Slack app can run in this server.',
        AgentQuestion: 'Which agent goes to Slack?',
        AgentLede: 'The agent gets its own Slack app, with its own name and icon. People chat with it directly.',
        AllAgentsChoiceText: 'One Slack app that answers for all agents.',
        IconUploadText: 'Upload an app icon in Slack under Basic Information > Display Information.',
        StepLabels: ['Agent', 'Slack app', 'Connect', 'Done'],
    },
};

/** The words for the state of an app. `Active` means the server gave no live state. */
export const STATE_LABELS: Record<AppRowState, string> = {
    Running: 'Running',
    Disabled: 'Off',
    Failed: 'Failed',
    Active: 'Not running',
};

/** The name of the All agents choice in the agent step. */
export const ALL_AGENTS_CHOICE_NAME = 'All agents (MJ)';
