import { Command, Flags, type Interfaces } from '@oclif/core';
import chalk from 'chalk';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MessagingBotEngine } from '@memberjunction/core-entities';
import {
  BuildMessagingBotAppPackage,
  BuildMessagingBotPackageContent,
  DEFAULT_TEAMS_SCOPES,
  DefaultTeamsIconPaths,
  MANIFEST_FILE_NAME,
  RESERVED_COMMANDS,
  SelectManifestAgents,
  type MessagingBotPackageContent,
  type TeamsAppManifest,
  type TeamsAppScope,
} from '@memberjunction/teams-app-manifest';
import { GetRawConfig } from '../../config.js';
import { BuildContextUser, CloseConnectionPool, EnsureProviderInitialized } from '../../utils/open-app-context.js';
import {
  FindRecordBot,
  LoadActiveAgents,
  MissingFlagsForFlagsOnlyMode,
  OverridesFromFlags,
  ReadTeamsBotSettings,
  type TeamsBotSettings,
} from '../../lib/teams-manifest.js';

/** Icon files given by flags. */
interface IconFlags {
  Color?: Uint8Array;
  Outline?: Uint8Array;
}

/** The parsed flags of `mj teams manifest`. */
type ManifestFlags = Interfaces.InferredFlags<typeof TeamsManifest.flags>;

/** The scopes a manifest can use, in the order the help lists them. */
const SCOPE_OPTIONS: readonly TeamsAppScope[] = ['personal', 'team', 'groupChat'];

/**
 * CLI command: `mj teams manifest`.
 *
 * Makes the Microsoft Teams app package of a Teams bot record (the main bot, or one agent's bot):
 * manifest.json, the two icons, and the zip to upload in Teams. With `--bot-id`, builds the main bot
 * app from the flags only.
 */
export default class TeamsManifest extends Command {
  static description =
    'Make the Microsoft Teams app package (manifest.json, icons and zip) of a Teams bot record: the main bot, or with --agent the bot of one agent. ' +
    'The app version goes up by one patch number each time, or use --app-version. Other flags override the record values for this run. ' +
    'With --bot-id, builds the main bot app from the flags only.';

  static examples = [
    '<%= config.bin %> teams manifest',
    '<%= config.bin %> teams manifest --agent "Sage"',
    '<%= config.bin %> teams manifest --bot-id 11111111-2222-3333-4444-555555555555 --app-version 1.0.0 --developer-name "Example Org" --website-url https://example.org --privacy-url https://example.org/privacy --terms-url https://example.org/terms',
  ];

  static flags = {
    'app-version': Flags.string({ description: 'App version, MAJOR.MINOR.PATCH. Default: the bot record version plus one patch number' }),
    output: Flags.string({ char: 'o', description: 'Folder for manifest.json, the icons and the zip', default: './teams-app' }),
    agent: Flags.string({ description: 'Build the app of this agent\'s Teams bot. Default: the main bot' }),
    'bot-id': Flags.string({
      description:
        'Microsoft App ID of the Azure Bot. Builds the main bot app from the flags only, without bot records. Needs --app-version and the publisher flags',
    }),
    'app-id': Flags.string({ description: 'Teams app ID (a GUID). Default: the bot ID' }),
    'short-name': Flags.string({ description: 'Short app name (at most 30 characters)' }),
    'full-name': Flags.string({ description: 'Full app name (at most 100 characters)' }),
    'short-description': Flags.string({ description: 'Short description (at most 80 characters)' }),
    'full-description': Flags.string({ description: 'Full description (at most 4000 characters)' }),
    'developer-name': Flags.string({ description: 'Name of the organization that publishes the app (at most 32 characters)' }),
    'website-url': Flags.string({ description: 'Developer website URL' }),
    'privacy-url': Flags.string({ description: 'Privacy statement URL' }),
    'terms-url': Flags.string({ description: 'Terms of use URL' }),
    'accent-color': Flags.string({ description: 'Icon background color, #RRGGBB' }),
    'valid-domain': Flags.string({ description: 'Domain the app may open, for example the MJ Explorer host. Repeat for more than one', multiple: true }),
    scope: Flags.option({
      description: `Where people can use the bot. Repeat for more than one. Default: the bot's AppSettings scopes, else ${DEFAULT_TEAMS_SCOPES.join(', ')}`,
      options: SCOPE_OPTIONS,
      multiple: true,
    })(),
    'exclude-agent': Flags.string({ description: 'Agent name to leave out of the command menu. Repeat for more than one', multiple: true }),
    'file-upload-permission': Flags.boolean({
      description:
        'Ask for File.ReadWriteSelected.User so the bot can read files people attach. Teams refuses this permission before 15 January 2027',
      allowNo: false,
    }),
    'color-icon': Flags.string({ description: "Path of a 192x192 color PNG. Default: made from the agent's logo or Font Awesome icon, else the MemberJunction icon" }),
    'outline-icon': Flags.string({ description: "Path of a 32x32 white-on-transparent PNG. Default: made from the agent's logo or Font Awesome icon, else the MemberJunction icon" }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(TeamsManifest);
    try {
      const settings = ReadTeamsBotSettings(GetRawConfig().config);
      const icons = await this.readIconFlags(flags);
      const content = flags['bot-id']
        ? await this.buildFromFlags(flags, flags['bot-id'], settings, icons)
        : await this.buildFromRecords(flags, settings, icons);
      const zipPath = await this.writeOutput(resolve(flags.output), content);
      this.printSummary(content.Manifest, zipPath);
    } catch (error) {
      this.error(error instanceof Error ? error.message : String(error));
    } finally {
      await CloseConnectionPool();
    }
  }

  /** Records mode: the main bot, or the bot of `--agent`. Saves the new app version on the bot. */
  private async buildFromRecords(flags: ManifestFlags, settings: TeamsBotSettings, icons: IconFlags): Promise<MessagingBotPackageContent> {
    const provider = await EnsureProviderInitialized();
    const contextUser = await BuildContextUser();
    await MessagingBotEngine.Instance.Config(false, contextUser, provider);
    await AIEngineBase.Instance.Config(false, contextUser, provider);
    const botID = FindRecordBot(MessagingBotEngine.Instance.Bots, flags.agent, AIEngineBase.Instance.Agents);
    return BuildMessagingBotAppPackage(botID, contextUser, provider, {
      ValidDomains: flags['valid-domain'] ?? [],
      AllowedAgentIDs: settings.AllowedAgentIDs,
      ExcludeAgentNames: flags['exclude-agent'] ?? [],
      Overrides: OverridesFromFlags(flags, icons),
    });
  }

  /** Flags-only mode: the main bot app from the flags, without bot records. */
  private async buildFromFlags(
    flags: ManifestFlags,
    botAppId: string,
    settings: TeamsBotSettings,
    icons: IconFlags
  ): Promise<MessagingBotPackageContent> {
    if (flags.agent) {
      throw new Error('--agent works only without --bot-id.');
    }
    const missing = MissingFlagsForFlagsOnlyMode(flags);
    if (missing.length > 0) {
      throw new Error(`--bot-id needs these flags too: ${missing.join(', ')}.`);
    }
    const agents = SelectManifestAgents(await LoadActiveAgents(await BuildContextUser()), settings.AllowedAgentIDs, flags['exclude-agent'] ?? []);
    const defaults = DefaultTeamsIconPaths();
    return BuildMessagingBotPackageContent({
      Bot: { AppID: botAppId, AgentID: null, AppVersion: flags['app-version'] ?? '', AppSettings: null },
      Agent: null,
      MainBotAgents: agents.map((agent) => ({ Name: agent.Name ?? '', Description: agent.Description })),
      Publisher: null,
      ValidDomains: flags['valid-domain'] ?? [],
      Overrides: OverridesFromFlags(flags, icons),
      DefaultIcons: { Color: await readFile(defaults.Color), Outline: await readFile(defaults.Outline) },
      AgentIcons: null,
    });
  }

  private async readIconFlags(flags: ManifestFlags): Promise<IconFlags> {
    return {
      Color: flags['color-icon'] ? await readFile(flags['color-icon']) : undefined,
      Outline: flags['outline-icon'] ? await readFile(flags['outline-icon']) : undefined,
    };
  }

  /** Writes manifest.json, the icons and the zip. Returns the zip path. */
  private async writeOutput(outputDir: string, content: MessagingBotPackageContent): Promise<string> {
    const zipPath = join(outputDir, content.FileName);
    await mkdir(outputDir, { recursive: true });
    await writeFile(join(outputDir, MANIFEST_FILE_NAME), JSON.stringify(content.Manifest, null, 2) + '\n');
    await writeFile(join(outputDir, content.Manifest.icons.color), content.ColorIcon);
    await writeFile(join(outputDir, content.Manifest.icons.outline), content.OutlineIcon);
    await writeFile(zipPath, content.Zip);
    return zipPath;
  }

  private printSummary(manifest: TeamsAppManifest, zipPath: string): void {
    const lists = manifest.bots[0].commandLists.map((list) => list.commands.length);
    const agentCommands = manifest.bots[0].commandLists.flatMap((list) => list.commands).length - RESERVED_COMMANDS.length;
    this.log(chalk.green(`\n✓ Teams app package ${manifest.version} is ready.`));
    this.log(`  App:               ${manifest.name.short}`);
    this.log(`  Agent commands:    ${Math.max(agentCommands, 0)}`);
    this.log(`  Commands per list: ${lists.join(', ')} (${lists.length} list${lists.length === 1 ? '' : 's'})`);
    this.log(`  Scopes:            ${manifest.bots[0].scopes.join(', ')}`);
    this.log(`  File permission:   ${manifest.authorization ? 'requested' : 'not requested'}`);
    this.log(`  Output:            ${zipPath}`);
    this.log('\nUpload the zip in Teams (Apps > Manage your apps > Upload an app) or in the Teams admin center.');
  }
}
