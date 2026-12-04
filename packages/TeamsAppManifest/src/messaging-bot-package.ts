/**
 * @module @memberjunction/teams-app-manifest
 * @description Builds the Teams app package of one `MJ: Messaging Bots` record.
 */

import { readFile } from 'node:fs/promises';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    MESSAGING_BOTS_ENTITY,
    MessagingBotEngine,
    MissingPublisherFields,
    type ITeamsPublisherDetails,
    type MessagingBotAppSettings,
    type MJMessagingBotEntityExtended,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDsEqual } from '@memberjunction/global';
import { LoadAgentIcons } from './agent-icons.js';
import { BuildTeamsAppPackage, DefaultTeamsIconPaths, TeamsAppPackageFileName } from './app-package.js';
import { NextAppVersion } from './app-version.js';
import { BuildTeamsAppManifest } from './build-manifest.js';
import { SelectManifestAgents } from './main-bot-agents.js';
import {
    MAX_FULL_DESCRIPTION_LENGTH,
    MAX_FULL_NAME_LENGTH,
    MAX_SHORT_DESCRIPTION_LENGTH,
    MAX_SHORT_NAME_LENGTH,
} from './manifest-validation.js';
import type { TeamsAppManifest, TeamsAppScope, TeamsManifestAgent } from './manifest-types.js';

/** Texts of the main bot app when its `AppSettings` give none. */
export const MAIN_BOT_TEXTS = {
    ShortName: 'MemberJunction',
    FullName: 'MemberJunction Bot',
    ShortDescription: 'Chat with MemberJunction agents and get MJ notifications in Teams.',
    FullDescription:
        'Chat with MemberJunction AI agents and receive MemberJunction notifications in Microsoft Teams. Mention the bot to see the agents you can use.',
} as const;

const ELLIPSIS = '...';

/** Values that win over the record values for one package build. */
export interface MessagingBotPackageOverrides {
    AppVersion?: string;
    /** Teams app ID. Default: the bot's App ID. */
    AppID?: string;
    ShortName?: string;
    FullName?: string;
    ShortDescription?: string;
    FullDescription?: string;
    DeveloperName?: string;
    WebsiteUrl?: string;
    PrivacyUrl?: string;
    TermsOfUseUrl?: string;
    AccentColor?: string;
    Scopes?: TeamsAppScope[];
    RequestFileUploadPermission?: boolean;
    ColorIcon?: Uint8Array;
    OutlineIcon?: Uint8Array;
}

/** Everything {@link BuildMessagingBotPackageContent} needs. */
export interface MessagingBotPackageInput {
    Bot: { AppID: string; AgentID: string | null; AppVersion: string; AppSettings: MessagingBotAppSettings | null };
    /** The bot's agent. Null for the main bot. */
    Agent: { Name: string; Description: string | null } | null;
    /** The main bot's command menu agents. Empty for an agent bot. */
    MainBotAgents: TeamsManifestAgent[];
    Publisher: ITeamsPublisherDetails | null;
    ValidDomains: string[];
    Overrides: MessagingBotPackageOverrides;
    DefaultIcons: { Color: Uint8Array; Outline: Uint8Array };
    /** The agent's icons. Null for the main bot. */
    AgentIcons: { Color: Uint8Array; Outline: Uint8Array } | null;
}

/** A built app package. */
export interface MessagingBotPackageContent {
    Manifest: TeamsAppManifest;
    FileName: string;
    Zip: Buffer;
    ColorIcon: Uint8Array;
    OutlineIcon: Uint8Array;
}

/** Options of {@link BuildMessagingBotAppPackage}. */
export interface MessagingBotPackageOptions {
    /** Domains the app may open, for example the MJ Explorer host. */
    ValidDomains: string[];
    /** Main bot only: the `AllowedAgentIDs` of the Teams extension settings. */
    AllowedAgentIDs?: string[];
    /** Main bot only: agent names to leave out of the command menu. */
    ExcludeAgentNames?: string[];
    Overrides?: MessagingBotPackageOverrides;
}

/** Cuts text to `maxLength` characters, ending with an ellipsis when cut. */
export function FitText(text: string, maxLength: number): string {
    const oneLine = text.replace(/\s+/g, ' ').trim();
    if (oneLine.length <= maxLength) {
        return oneLine;
    }
    return oneLine.slice(0, maxLength - ELLIPSIS.length).trimEnd() + ELLIPSIS;
}

/**
 * Builds the manifest and the zip of one bot. Override values win, then `AppSettings`, then the
 * defaults: the agent's name and description for an agent bot, {@link MAIN_BOT_TEXTS} for the main bot.
 * The version is the override, else `NextAppVersion(Bot.AppVersion)`.
 * The icons are the override, else the agent icons, else the MJ icons.
 * @throws Error that names the missing publisher fields, or any manifest or icon problem.
 */
export function BuildMessagingBotPackageContent(input: MessagingBotPackageInput): MessagingBotPackageContent {
    const publisher = completePublisher(input.Publisher, input.Overrides);
    const settings = input.Bot.AppSettings ?? {};
    const texts = { ...defaultTexts(input.Agent), ...definedTexts(settings), ...definedTexts(input.Overrides) };
    const manifest = BuildTeamsAppManifest({
        AppVersion: input.Overrides.AppVersion ?? NextAppVersion(input.Bot.AppVersion),
        BotAppId: input.Bot.AppID,
        AppId: input.Overrides.AppID,
        ShortName: texts.ShortName,
        FullName: texts.FullName,
        ShortDescription: texts.ShortDescription,
        FullDescription: texts.FullDescription,
        DeveloperName: publisher.PublisherName,
        WebsiteUrl: publisher.WebsiteURL,
        PrivacyUrl: publisher.PrivacyURL,
        TermsOfUseUrl: publisher.TermsURL,
        AccentColor: input.Overrides.AccentColor ?? publisher.AccentColor ?? undefined,
        ValidDomains: input.ValidDomains,
        Scopes: input.Overrides.Scopes ?? settings.Scopes ?? undefined,
        ForSingleAgent: !!input.Bot.AgentID,
        Agents: input.Bot.AgentID ? [] : input.MainBotAgents,
        RequestFileUploadPermission: input.Overrides.RequestFileUploadPermission ?? settings.RequestFileUploadPermission ?? false,
    });
    const colorIcon = input.Overrides.ColorIcon ?? input.AgentIcons?.Color ?? input.DefaultIcons.Color;
    const outlineIcon = input.Overrides.OutlineIcon ?? input.AgentIcons?.Outline ?? input.DefaultIcons.Outline;
    return {
        Manifest: manifest,
        FileName: TeamsAppPackageFileName(manifest),
        Zip: BuildTeamsAppPackage({ Manifest: manifest, ColorIcon: colorIcon, OutlineIcon: outlineIcon }),
        ColorIcon: colorIcon,
        OutlineIcon: outlineIcon,
    };
}

/**
 * Builds the app package of one bot record as `contextUser`, then saves the package version on the bot.
 * Nothing is saved when the package cannot be built.
 * @throws Error when the bot or its agent is not found, the publisher details are missing, or the save fails.
 */
export async function BuildMessagingBotAppPackage(
    botID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options: MessagingBotPackageOptions,
): Promise<MessagingBotPackageContent> {
    await MessagingBotEngine.Instance.Config(false, contextUser, provider);
    await AIEngineBase.Instance.Config(false, contextUser, provider);
    const bot = await provider.GetEntityObject<MJMessagingBotEntityExtended>(MESSAGING_BOTS_ENTITY, contextUser);
    if (!(await bot.Load(botID))) {
        throw new Error(`The messaging bot ${botID} was not found.`);
    }
    completePublisher(MessagingBotEngine.Instance.TeamsPublisherDetails, options.Overrides ?? {});
    const agentIcons = bot.AgentID ? await LoadAgentIcons(bot.AgentID, contextUser, provider) : null;
    const content = BuildMessagingBotPackageContent({
        Bot: { AppID: bot.AppID, AgentID: bot.AgentID, AppVersion: bot.AppVersion, AppSettings: bot.AppSettingsObject },
        Agent: findAgent(bot.AgentID),
        MainBotAgents: bot.AgentID ? [] : mainBotAgents(options),
        Publisher: MessagingBotEngine.Instance.TeamsPublisherDetails,
        ValidDomains: options.ValidDomains,
        Overrides: options.Overrides ?? {},
        DefaultIcons: await readDefaultIcons(),
        AgentIcons: agentIcons,
    });
    bot.AppVersion = content.Manifest.version;
    if (!(await bot.Save())) {
        throw new Error(`Could not save the app version on the bot: ${bot.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    return content;
}

type AppTexts = { ShortName: string; FullName: string; ShortDescription: string; FullDescription: string };

function defaultTexts(agent: MessagingBotPackageInput['Agent']): AppTexts {
    if (!agent) {
        return { ...MAIN_BOT_TEXTS };
    }
    const description = agent.Description?.replace(/\s+/g, ' ').trim() || `Chat with the ${agent.Name} agent of MemberJunction in Microsoft Teams.`;
    const firstSentence = description.split(/(?<=[.!?])\s/)[0];
    return {
        ShortName: FitText(agent.Name, MAX_SHORT_NAME_LENGTH),
        FullName: FitText(agent.Name, MAX_FULL_NAME_LENGTH),
        ShortDescription: FitText(firstSentence, MAX_SHORT_DESCRIPTION_LENGTH),
        FullDescription: FitText(description, MAX_FULL_DESCRIPTION_LENGTH),
    };
}

/** The non-empty texts of `AppSettings` or the overrides. */
function definedTexts(source: Partial<Record<keyof AppTexts, string | null | undefined>>): Partial<AppTexts> {
    const result: Partial<AppTexts> = {};
    for (const key of ['ShortName', 'FullName', 'ShortDescription', 'FullDescription'] as const) {
        const value = source[key]?.trim();
        if (value) {
            result[key] = value;
        }
    }
    return result;
}

/**
 * The publisher details with the overrides applied.
 * @throws Error that names the missing publisher fields.
 */
function completePublisher(details: ITeamsPublisherDetails | null, overrides: MessagingBotPackageOverrides): ITeamsPublisherDetails {
    const publisher = publisherWithOverrides(details, overrides);
    const missing = MissingPublisherFields(publisher);
    if (missing.length > 0) {
        throw new Error(`Set the Teams publisher details first (Explorer > Communication > Chat Apps). Missing: ${missing.join(', ')}.`);
    }
    return publisher;
}

function publisherWithOverrides(details: ITeamsPublisherDetails | null, overrides: MessagingBotPackageOverrides): ITeamsPublisherDetails {
    return {
        PublisherName: overrides.DeveloperName ?? details?.PublisherName ?? '',
        WebsiteURL: overrides.WebsiteUrl ?? details?.WebsiteURL ?? '',
        PrivacyURL: overrides.PrivacyUrl ?? details?.PrivacyURL ?? '',
        TermsURL: overrides.TermsOfUseUrl ?? details?.TermsURL ?? '',
        AccentColor: details?.AccentColor ?? null,
    };
}

function findAgent(agentID: string | null): MessagingBotPackageInput['Agent'] {
    if (!agentID) {
        return null;
    }
    const agent = AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, agentID));
    if (!agent?.Name) {
        throw new Error(`The agent ${agentID} of the bot was not found.`);
    }
    return { Name: agent.Name, Description: agent.Description ?? null };
}

function mainBotAgents(options: MessagingBotPackageOptions): TeamsManifestAgent[] {
    const active = AIEngineBase.Instance.Agents
        .filter((agent) => agent.Status === 'Active')
        .sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? ''));
    return SelectManifestAgents(active, options.AllowedAgentIDs, options.ExcludeAgentNames ?? [])
        .map((agent) => ({ Name: agent.Name ?? '', Description: agent.Description }));
}

async function readDefaultIcons(): Promise<{ Color: Uint8Array; Outline: Uint8Array }> {
    const paths = DefaultTeamsIconPaths();
    return { Color: await readFile(paths.Color), Outline: await readFile(paths.Outline) };
}
