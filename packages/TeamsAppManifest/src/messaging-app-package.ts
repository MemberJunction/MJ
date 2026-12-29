/**
 * @module @memberjunction/teams-app-manifest
 * @description Builds the Teams app package of one `MJ: Messaging Apps` record.
 */

import { readFile } from 'node:fs/promises';
import { LogStatus, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    DEFAULT_TEAMS_APP_VERSION,
    MESSAGING_APPS_ENTITY,
    MessagingAppEngine,
    MissingPublisherFields,
    type ITeamsPublisherDetails,
    type MessagingAppConfiguration,
    type MJMessagingAppEntityExtended,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDsEqual } from '@memberjunction/global';
import { AgentCommandName } from './agent-command-name.js';
import { LoadAgentIcons } from './agent-icons.js';
import { BuildTeamsAppPackage, DefaultTeamsIconPaths, TeamsAppPackageFileName } from './app-package.js';
import { NextAppVersion } from './app-version.js';
import { BuildTeamsAppManifest, MAX_AGENT_COMMANDS, RESERVED_COMMANDS } from './build-manifest.js';
import { SelectManifestAgents } from './manifest-agents.js';
import {
    MAX_FULL_DESCRIPTION_LENGTH,
    MAX_FULL_NAME_LENGTH,
    MAX_SHORT_DESCRIPTION_LENGTH,
    MAX_SHORT_NAME_LENGTH,
} from './manifest-validation.js';
import type { TeamsAppManifest, TeamsAppScope, TeamsManifestAgent } from './manifest-types.js';

/** Texts of an All Agents Teams app when its `Configuration` gives none. */
export const MAIN_APP_TEXTS = {
    ShortName: 'MemberJunction',
    FullName: 'MemberJunction',
    ShortDescription: 'Chat with MemberJunction agents and get MJ notifications in Teams.',
    FullDescription:
        'Chat with MemberJunction AI agents and receive MemberJunction notifications in Microsoft Teams. Mention the app to see the agents you can use.',
} as const;

const ELLIPSIS = '...';

/** Values that win over the record values for one package build. */
export interface MessagingAppPackageOverrides {
    AppVersion?: string;
    /** Teams app ID. Default: the app's ExternalAppID. */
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

/** Everything {@link BuildMessagingAppPackageContent} needs. */
export interface MessagingAppPackageInput {
    App: {
        ExternalAppID: string;
        RoutingMode: 'All Agents' | 'Assigned Agents';
        Configuration: MessagingAppConfiguration | null;
    };
    /** Single assigned agent for a dedicated agent app, or null for All Agents / multi-agent apps. */
    SingleAgent: { Name: string; Description: string | null } | null;
    /** Command menu agents for All Agents or multi-agent apps. Empty for a single-agent app. */
    MenuAgents: TeamsManifestAgent[];
    Publisher: ITeamsPublisherDetails | null;
    ValidDomains: string[];
    Overrides: MessagingAppPackageOverrides;
    DefaultIcons: { Color: Uint8Array; Outline: Uint8Array };
    /** Single agent's icons, or null. */
    AgentIcons: { Color: Uint8Array; Outline: Uint8Array } | null;
}

/** A built app package. */
export interface MessagingAppPackageContent {
    Manifest: TeamsAppManifest;
    FileName: string;
    Zip: Buffer;
    ColorIcon: Uint8Array;
    OutlineIcon: Uint8Array;
    /** Non-fatal warnings produced while building the package (for example omitted menu agents). */
    Warnings: string[];
}

/** Options of {@link BuildMessagingAppPackage}. */
export interface MessagingAppPackageOptions {
    /** Domains the app may open, for example the MJ Explorer host. */
    ValidDomains: string[];
    /** All Agents apps only: optional allowed agent ID filter. */
    AllowedAgentIDs?: string[];
    /** Agent names to leave out of the command menu. */
    ExcludeAgentNames?: string[];
    Overrides?: MessagingAppPackageOverrides;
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
 * Builds the manifest and the zip of one MessagingApp. Override values win, then `Configuration`, then
 * defaults: the agent's name/description for a single-agent app, or {@link MAIN_APP_TEXTS}.
 */
export function BuildMessagingAppPackageContent(input: MessagingAppPackageInput): MessagingAppPackageContent {
    const publisher = completePublisher(input.Publisher, input.Overrides);
    const config = input.App.Configuration ?? {};
    const texts = { ...defaultTexts(input.SingleAgent), ...definedTexts(config), ...definedTexts(input.Overrides) };
    const currentVersion = config.AppVersion ?? DEFAULT_TEAMS_APP_VERSION;
    const isSingleAgent = input.SingleAgent !== null;
    const fitted = isSingleAgent ? { Agents: [], Warnings: [] } : fitMenuAgents(input.MenuAgents);
    for (const warning of fitted.Warnings) {
        LogStatus(`TeamsAppManifest warning: ${warning}`);
    }
    const manifest = BuildTeamsAppManifest({
        AppVersion: input.Overrides.AppVersion ?? NextAppVersion(currentVersion),
        BotAppId: input.App.ExternalAppID,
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
        Scopes: input.Overrides.Scopes ?? config.Scopes ?? undefined,
        ForSingleAgent: isSingleAgent,
        Agents: fitted.Agents,
        RequestFileUploadPermission: input.Overrides.RequestFileUploadPermission ?? config.RequestFileUploadPermission ?? false,
    });
    const colorIcon = input.Overrides.ColorIcon ?? input.AgentIcons?.Color ?? input.DefaultIcons.Color;
    const outlineIcon = input.Overrides.OutlineIcon ?? input.AgentIcons?.Outline ?? input.DefaultIcons.Outline;
    return {
        Manifest: manifest,
        FileName: TeamsAppPackageFileName(manifest),
        Zip: BuildTeamsAppPackage({ Manifest: manifest, ColorIcon: colorIcon, OutlineIcon: outlineIcon }),
        ColorIcon: colorIcon,
        OutlineIcon: outlineIcon,
        Warnings: fitted.Warnings,
    };
}

/**
 * Builds the Teams app package of one `MJ: Messaging Apps` record as `contextUser`, then saves the
 * incremented `Configuration.AppVersion` on the record.
 */
export async function BuildMessagingAppPackage(
    appID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options: MessagingAppPackageOptions,
): Promise<MessagingAppPackageContent> {
    await MessagingAppEngine.Instance.Config(false, contextUser, provider);
    await AIEngineBase.Instance.Config(false, contextUser, provider);
    const app = await provider.GetEntityObject<MJMessagingAppEntityExtended>(MESSAGING_APPS_ENTITY, contextUser);
    if (!(await app.Load(appID))) {
        throw new Error(`The messaging app ${appID} was not found.`);
    }
    completePublisher(MessagingAppEngine.Instance.TeamsPublisherDetails, options.Overrides ?? {});

    const assignedRows = app.RoutingMode === 'Assigned Agents' ? MessagingAppEngine.Instance.AgentsForApp(app.ID) : [];
    const singleAgentID = assignedRows.length === 1 ? assignedRows[0].AgentID : null;
    const agentIcons = singleAgentID ? await LoadAgentIcons(singleAgentID, contextUser, provider) : null;
    const menuAgents = singleAgentID
        ? []
        : selectMenuAgents(assignedRows.length > 0 ? assignedRows.map((r) => r.AgentID) : options.AllowedAgentIDs, options.ExcludeAgentNames ?? []);

    const content = BuildMessagingAppPackageContent({
        App: {
            ExternalAppID: app.ExternalAppID,
            RoutingMode: app.RoutingMode,
            Configuration: app.ConfigurationObject,
        },
        SingleAgent: findAgent(singleAgentID),
        MenuAgents: menuAgents,
        Publisher: MessagingAppEngine.Instance.TeamsPublisherDetails,
        ValidDomains: options.ValidDomains,
        Overrides: options.Overrides ?? {},
        DefaultIcons: await readDefaultIcons(),
        AgentIcons: agentIcons,
    });

    app.ConfigurationObject = {
        ...(app.ConfigurationObject ?? {}),
        AppVersion: content.Manifest.version,
    };
    if (!(await app.Save())) {
        throw new Error(`Could not save the app version on the messaging app: ${app.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    return content;
}

function fitMenuAgents(agents: readonly TeamsManifestAgent[]): { Agents: TeamsManifestAgent[]; Warnings: string[] } {
    const reserved = new Set(RESERVED_COMMANDS.map((command) => command.title));
    const seen = new Set<string>();
    const usable: TeamsManifestAgent[] = [];
    const omittedReserved: string[] = [];
    const omittedDuplicate: string[] = [];
    const omittedOverLimit: string[] = [];

    for (const agent of agents) {
        const title = AgentCommandName(agent.Name);
        if (!title || reserved.has(title)) {
            omittedReserved.push(agent.Name || '(unnamed)');
            continue;
        }
        if (seen.has(title)) {
            omittedDuplicate.push(agent.Name);
            continue;
        }
        if (usable.length >= MAX_AGENT_COMMANDS) {
            omittedOverLimit.push(agent.Name);
            continue;
        }
        seen.add(title);
        usable.push(agent);
    }

    const warnings: string[] = [];
    if (omittedReserved.length > 0) {
        warnings.push(`Omitted from Teams command menu (empty or reserved command title): ${omittedReserved.join(', ')}`);
    }
    if (omittedDuplicate.length > 0) {
        warnings.push(`Omitted from Teams command menu (duplicate command title): ${omittedDuplicate.join(', ')}`);
    }
    if (omittedOverLimit.length > 0) {
        warnings.push(`Omitted from Teams command menu (Teams limit of ${MAX_AGENT_COMMANDS} agent commands): ${omittedOverLimit.join(', ')}`);
    }
    return { Agents: usable, Warnings: warnings };
}

type AppTexts = { ShortName: string; FullName: string; ShortDescription: string; FullDescription: string };

function defaultTexts(agent: MessagingAppPackageInput['SingleAgent']): AppTexts {
    if (!agent) {
        return { ...MAIN_APP_TEXTS };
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

function completePublisher(details: ITeamsPublisherDetails | null, overrides: MessagingAppPackageOverrides): ITeamsPublisherDetails {
    const publisher = publisherWithOverrides(details, overrides);
    const missing = MissingPublisherFields(publisher);
    if (missing.length > 0) {
        throw new Error(`Fill in the App listing first (Explorer > Agent Relay > Microsoft Teams). Missing: ${missing.join(', ')}.`);
    }
    return publisher;
}

function publisherWithOverrides(details: ITeamsPublisherDetails | null, overrides: MessagingAppPackageOverrides): ITeamsPublisherDetails {
    return {
        PublisherName: overrides.DeveloperName ?? details?.PublisherName ?? '',
        WebsiteURL: overrides.WebsiteUrl ?? details?.WebsiteURL ?? '',
        PrivacyURL: overrides.PrivacyUrl ?? details?.PrivacyURL ?? '',
        TermsURL: overrides.TermsOfUseUrl ?? details?.TermsURL ?? '',
        AccentColor: details?.AccentColor ?? null,
    };
}

function findAgent(agentID: string | null): MessagingAppPackageInput['SingleAgent'] {
    if (!agentID) {
        return null;
    }
    const agent = AIEngineBase.Instance.Agents.find((candidate) => UUIDsEqual(candidate.ID, agentID));
    if (!agent?.Name) {
        throw new Error(`The agent ${agentID} assigned to this messaging app was not found.`);
    }
    return { Name: agent.Name, Description: agent.Description ?? null };
}

function selectMenuAgents(allowedAgentIDs: string[] | undefined, excludeAgentNames: string[]): TeamsManifestAgent[] {
    const active = AIEngineBase.Instance.Agents
        .filter((agent) => agent.Status === 'Active')
        .sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? ''));
    return SelectManifestAgents(active, allowedAgentIDs, excludeAgentNames).map((agent) => ({
        Name: agent.Name ?? '',
        Description: agent.Description,
    }));
}

async function readDefaultIcons(): Promise<{ Color: Uint8Array; Outline: Uint8Array }> {
    const paths = DefaultTeamsIconPaths();
    return { Color: await readFile(paths.Color), Outline: await readFile(paths.Outline) };
}
