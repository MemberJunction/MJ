/**
 * @module @memberjunction/teams-app-manifest
 * @description Builds the Microsoft Teams app manifest for the MJ bot.
 */

import { AgentCommandName } from './agent-command-name.js';
import { ValidateTeamsAppManifestOptions } from './manifest-validation.js';
import type {
    TeamsAppManifest,
    TeamsAppManifestOptions,
    TeamsAppScope,
    TeamsBot,
    TeamsBotCommand,
    TeamsBotCommandList,
    TeamsManifestAgent,
} from './manifest-types.js';

/** The manifest schema the builder writes. */
export const TEAMS_MANIFEST_SCHEMA_URL = 'https://developer.microsoft.com/en-us/json-schemas/teams/v1.30/MicrosoftTeams.schema.json';

/** The manifest schema version the builder writes. */
export const TEAMS_MANIFEST_VERSION = '1.30';

/** The color icon file name in the app package. */
export const COLOR_ICON_FILE_NAME = 'color.png';

/** The outline icon file name in the app package. */
export const OUTLINE_ICON_FILE_NAME = 'outline.png';

/** The MemberJunction brand blue. */
export const DEFAULT_ACCENT_COLOR = '#264FAF';

/** Scopes used when the options give none. */
export const DEFAULT_TEAMS_SCOPES: readonly TeamsAppScope[] = ['personal', 'team'];

/** Bot commands that every manifest has, before the agent commands. The bot answers them itself. */
export const RESERVED_COMMANDS: readonly TeamsBotCommand[] = [
    { title: 'agents', description: 'List the agents you can use' },
    { title: 'new', description: 'Start a new conversation' },
];

/** Bot commands of a single-agent app. */
export const SINGLE_AGENT_COMMANDS: readonly TeamsBotCommand[] = RESERVED_COMMANDS.filter((command) => command.title === 'new');

/** The schema allows at most 3 entries in `bots[].commandLists`. */
export const MAX_COMMAND_LISTS = 3;

/** The schema allows at most 12 entries in `commandLists[].commands`. */
export const MAX_COMMANDS_PER_LIST = 12;

/** All command slots (3 lists of 12) less the reserved commands. */
export const MAX_AGENT_COMMANDS = MAX_COMMAND_LISTS * MAX_COMMANDS_PER_LIST - RESERVED_COMMANDS.length;

/**
 * The Teams command menu shows the description on one line in a narrow popup. 100 characters keeps
 * it readable there and stays far below the schema limit of 4000.
 */
export const MAX_COMMAND_DESCRIPTION_LENGTH = 100;

const ELLIPSIS = '...';
const FILE_UPLOAD_PERMISSION = 'File.ReadWriteSelected.User';

/**
 * The command description for an agent: the first sentence of its description on one line, cut to
 * {@link MAX_COMMAND_DESCRIPTION_LENGTH} characters. `Ask <Agent Name>` when it has no description.
 */
export function AgentCommandDescription(agent: TeamsManifestAgent): string {
    const text = (agent.Description ?? '').replace(/\s+/g, ' ').trim();
    if (!text) {
        return `Ask ${agent.Name}`;
    }
    const firstSentence = text.split(/(?<=[.!?])\s/)[0];
    if (firstSentence.length <= MAX_COMMAND_DESCRIPTION_LENGTH) {
        return firstSentence;
    }
    return firstSentence.slice(0, MAX_COMMAND_DESCRIPTION_LENGTH - ELLIPSIS.length).trimEnd() + ELLIPSIS;
}

/**
 * The bot commands: `agents` and `new`, then one command per agent sorted by title.
 * @throws Error when there are more than {@link MAX_AGENT_COMMANDS} agents, when two agents give the
 * same title, or when a title is empty or equal to a reserved command.
 */
export function BuildAgentCommands(agents: TeamsManifestAgent[]): TeamsBotCommand[] {
    assertAgentCountFits(agents.length);
    const agentCommands = agents.map((agent) => ({ agent, command: agentCommand(agent) }));
    assertTitlesAreUsable(agentCommands);
    const sorted = agentCommands.map((entry) => entry.command).sort((a, b) => a.title.localeCompare(b.title));
    return [...RESERVED_COMMANDS.map((command) => ({ ...command })), ...sorted];
}

/**
 * Builds the Teams app manifest (schema v1.30) for the MJ bot. The manifest uses
 * {@link COLOR_ICON_FILE_NAME} and {@link OUTLINE_ICON_FILE_NAME} as icon files.
 * @throws Error when an option breaks a schema rule or an agent command rule.
 */
export function BuildTeamsAppManifest(options: TeamsAppManifestOptions): TeamsAppManifest {
    ValidateTeamsAppManifestOptions(options);
    const scopes = [...(options.Scopes ?? DEFAULT_TEAMS_SCOPES)];
    const manifest: TeamsAppManifest = {
        $schema: TEAMS_MANIFEST_SCHEMA_URL,
        manifestVersion: TEAMS_MANIFEST_VERSION,
        version: options.AppVersion,
        id: options.AppId ?? options.BotAppId,
        developer: {
            name: options.DeveloperName,
            websiteUrl: options.WebsiteUrl,
            privacyUrl: options.PrivacyUrl,
            termsOfUseUrl: options.TermsOfUseUrl,
        },
        name: { short: options.ShortName, full: options.FullName },
        description: { short: options.ShortDescription, full: options.FullDescription },
        icons: { color: COLOR_ICON_FILE_NAME, outline: OUTLINE_ICON_FILE_NAME },
        accentColor: options.AccentColor ?? DEFAULT_ACCENT_COLOR,
        bots: [buildBot(options, scopes)],
        permissions: ['identity', 'messageTeamMembers'],
        validDomains: [...(options.ValidDomains ?? [])],
    };
    if (scopes.includes('team')) {
        manifest.supportsChannelFeatures = 'tier1';
    }
    if (options.RequestFileUploadPermission) {
        addFileUploadPermission(manifest, options.BotAppId);
    }
    return manifest;
}

function buildBot(options: TeamsAppManifestOptions, scopes: TeamsAppScope[]): TeamsBot {
    const commands = options.ForSingleAgent
        ? SINGLE_AGENT_COMMANDS.map((command) => ({ ...command }))
        : BuildAgentCommands(options.Agents);
    return {
        botId: options.BotAppId,
        scopes,
        supportsFiles: true,
        isNotificationOnly: false,
        commandLists: splitIntoCommandLists(commands, scopes),
    };
}

function splitIntoCommandLists(commands: TeamsBotCommand[], scopes: TeamsAppScope[]): TeamsBotCommandList[] {
    const lists: TeamsBotCommandList[] = [];
    for (let start = 0; start < commands.length; start += MAX_COMMANDS_PER_LIST) {
        lists.push({
            scopes: [...scopes],
            triggers: ['mention'],
            commands: commands.slice(start, start + MAX_COMMANDS_PER_LIST),
        });
    }
    return lists;
}

function addFileUploadPermission(manifest: TeamsAppManifest, botAppId: string): void {
    manifest.webApplicationInfo = { id: botAppId };
    manifest.authorization = {
        permissions: { resourceSpecific: [{ name: FILE_UPLOAD_PERMISSION, type: 'Application' }] },
    };
}

function agentCommand(agent: TeamsManifestAgent): TeamsBotCommand {
    return { title: AgentCommandName(agent.Name), description: AgentCommandDescription(agent) };
}

function assertAgentCountFits(agentCount: number): void {
    if (agentCount <= MAX_AGENT_COMMANDS) {
        return;
    }
    throw new Error(
        `There are ${agentCount} agents, but a Teams app manifest has room for at most ${MAX_AGENT_COMMANDS} agent commands ` +
        `(${MAX_COMMAND_LISTS} command lists of ${MAX_COMMANDS_PER_LIST} commands, less the ${RESERVED_COMMANDS.length} reserved commands). ` +
        `Leave at least ${agentCount - MAX_AGENT_COMMANDS} agent(s) out with --exclude-agent "<Agent Name>".`,
    );
}

function assertTitlesAreUsable(entries: { agent: TeamsManifestAgent; command: TeamsBotCommand }[]): void {
    const reserved = new Set(RESERVED_COMMANDS.map((command) => command.title));
    const agentByTitle = new Map<string, TeamsManifestAgent>();
    for (const { agent, command } of entries) {
        if (!command.title) {
            throw new Error(`The agent name "${agent.Name}" has no letter or digit, so it gives no command title. Rename the agent or leave it out with --exclude-agent.`);
        }
        if (reserved.has(command.title)) {
            throw new Error(`The agent "${agent.Name}" gives the command "${command.title}", which is reserved for the bot. Rename the agent or leave it out with --exclude-agent.`);
        }
        const other = agentByTitle.get(command.title);
        if (other) {
            throw new Error(`The agents "${other.Name}" and "${agent.Name}" both give the command "${command.title}". Rename one or leave one out with --exclude-agent.`);
        }
        agentByTitle.set(command.title, agent);
    }
}
