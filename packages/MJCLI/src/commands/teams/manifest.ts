import { Command, Flags, type Interfaces } from '@oclif/core';
import chalk from 'chalk';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  BuildTeamsAppManifest,
  BuildTeamsAppPackage,
  DEFAULT_ACCENT_COLOR,
  DEFAULT_TEAMS_SCOPES,
  DefaultTeamsIconPaths,
  MANIFEST_FILE_NAME,
  SelectManifestAgents,
  TeamsAppPackageFileName,
  type TeamsAppManifest,
  type TeamsAppScope,
  type TeamsManifestAgentRow,
} from '@memberjunction/teams-app-manifest';
import { GetRawConfig } from '../../config.js';
import { BuildContextUser, CloseConnectionPool } from '../../utils/open-app-context.js';
import { LoadActiveAgents, ReadTeamsBotSettings, ResolveBotAppId } from '../../lib/teams-manifest.js';

/** The two icon files, read from disk. */
interface IconFiles {
  Color: Buffer;
  Outline: Buffer;
}

/** The parsed flags of `mj teams manifest`. */
type ManifestFlags = Interfaces.InferredFlags<typeof TeamsManifest.flags>;

/** The scopes a manifest can use, in the order the help lists them. */
const SCOPE_OPTIONS: readonly TeamsAppScope[] = ['personal', 'team', 'groupChat'];

/**
 * CLI command: `mj teams manifest`.
 *
 * Makes the Microsoft Teams app package for the MJ Teams bot: manifest.json with one bot command per
 * agent the bot can run, the two icons, and the zip to upload in Teams.
 */
export default class TeamsManifest extends Command {
  static description =
    'Make the Microsoft Teams app package (manifest.json, icons and zip) for the MJ Teams bot, with one bot command per agent the bot can run. ' +
    'Agents are the active, directly discoverable agents, narrowed by AllowedAgentIDs in the TeamsMessagingExtension settings of mj.config.cjs. ' +
    'Teams allows at most 34 agent commands; leave agents out with --exclude-agent.';

  static examples = [
    '<%= config.bin %> teams manifest --app-version 1.0.0 --developer-name "Example Org" --website-url https://example.org --privacy-url https://example.org/privacy --terms-url https://example.org/terms',
    '<%= config.bin %> teams manifest --app-version 1.0.1 --developer-name "Example Org" --website-url https://example.org --privacy-url https://example.org/privacy --terms-url https://example.org/terms --valid-domain mj.example.org --exclude-agent "Demo Loop Agent"',
  ];

  static flags = {
    'app-version': Flags.string({ description: 'App version, MAJOR.MINOR.PATCH. Raise it for each update of an installed app.', required: true }),
    output: Flags.string({ char: 'o', description: 'Folder for manifest.json, the icons and the zip', default: './teams-app' }),
    'bot-id': Flags.string({ description: 'Microsoft App ID of the Azure Bot. Default: MicrosoftAppId in the TeamsMessagingExtension settings, else MICROSOFT_APP_ID' }),
    'app-id': Flags.string({ description: 'Teams app ID (a GUID). Default: the bot ID' }),
    'short-name': Flags.string({ description: 'Short app name (at most 30 characters)', default: 'MemberJunction' }),
    'full-name': Flags.string({ description: 'Full app name (at most 100 characters)', default: 'MemberJunction Bot' }),
    'short-description': Flags.string({ description: 'Short description (at most 80 characters)', default: 'Chat with MemberJunction agents and get MJ notifications in Teams.' }),
    'full-description': Flags.string({
      description: 'Full description (at most 4000 characters)',
      default: 'Chat with MemberJunction AI agents and receive MemberJunction notifications in Microsoft Teams. Mention the bot to see the agents you can use.',
    }),
    'developer-name': Flags.string({ description: 'Name of the organization that publishes the app (at most 32 characters)', required: true }),
    'website-url': Flags.string({ description: 'Developer website URL', required: true }),
    'privacy-url': Flags.string({ description: 'Privacy statement URL', required: true }),
    'terms-url': Flags.string({ description: 'Terms of use URL', required: true }),
    'accent-color': Flags.string({ description: 'Icon background color, #RRGGBB', default: DEFAULT_ACCENT_COLOR }),
    'valid-domain': Flags.string({ description: 'Domain the app may open, for example the MJ Explorer host. Repeat for more than one', multiple: true }),
    scope: Flags.option({
      description: `Where people can use the bot. Repeat for more than one. Default: ${DEFAULT_TEAMS_SCOPES.join(', ')}`,
      options: SCOPE_OPTIONS,
      multiple: true,
    })(),
    'exclude-agent': Flags.string({ description: 'Agent name to leave out of the command menu. Repeat for more than one', multiple: true }),
    'file-upload-permission': Flags.boolean({
      description:
        'Ask for File.ReadWriteSelected.User so the bot can read files people attach. Teams refuses this permission before 15 January 2027',
      default: false,
    }),
    'color-icon': Flags.string({ description: 'Path of a 192x192 color PNG. Default: the MemberJunction icon' }),
    'outline-icon': Flags.string({ description: 'Path of a 32x32 white-on-transparent PNG. Default: the MemberJunction icon' }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(TeamsManifest);
    try {
      const settings = ReadTeamsBotSettings(GetRawConfig().config);
      const botAppId = ResolveBotAppId(flags['bot-id'], settings, { MICROSOFT_APP_ID: process.env.MICROSOFT_APP_ID });
      const agents = SelectManifestAgents(await LoadActiveAgents(await BuildContextUser()), settings.AllowedAgentIDs, flags['exclude-agent'] ?? []);
      const manifest = this.buildManifest(flags, botAppId, agents);
      const icons = await this.readIcons(flags);
      const zipPath = await this.writeOutput(resolve(flags.output), manifest, icons);
      this.printSummary(manifest, agents.length, zipPath);
    } catch (error) {
      this.error(error instanceof Error ? error.message : String(error));
    } finally {
      await CloseConnectionPool();
    }
  }

  private buildManifest(flags: ManifestFlags, botAppId: string, agents: TeamsManifestAgentRow[]): TeamsAppManifest {
    return BuildTeamsAppManifest({
      AppVersion: flags['app-version'],
      BotAppId: botAppId,
      AppId: flags['app-id'],
      ShortName: flags['short-name'],
      FullName: flags['full-name'],
      ShortDescription: flags['short-description'],
      FullDescription: flags['full-description'],
      DeveloperName: flags['developer-name'],
      WebsiteUrl: flags['website-url'],
      PrivacyUrl: flags['privacy-url'],
      TermsOfUseUrl: flags['terms-url'],
      AccentColor: flags['accent-color'],
      ValidDomains: flags['valid-domain'] ?? [],
      Scopes: flags.scope,
      Agents: agents.map((agent) => ({ Name: agent.Name ?? '', Description: agent.Description })),
      RequestFileUploadPermission: flags['file-upload-permission'],
    });
  }

  private async readIcons(flags: ManifestFlags): Promise<IconFiles> {
    const defaults = DefaultTeamsIconPaths();
    return {
      Color: await readFile(flags['color-icon'] ?? defaults.Color),
      Outline: await readFile(flags['outline-icon'] ?? defaults.Outline),
    };
  }

  /** Writes manifest.json, the icons and the zip. Returns the zip path. */
  private async writeOutput(outputDir: string, manifest: TeamsAppManifest, icons: IconFiles): Promise<string> {
    const appPackage = BuildTeamsAppPackage({ Manifest: manifest, ColorIcon: icons.Color, OutlineIcon: icons.Outline });
    const zipPath = join(outputDir, TeamsAppPackageFileName(manifest));
    await mkdir(outputDir, { recursive: true });
    await writeFile(join(outputDir, MANIFEST_FILE_NAME), JSON.stringify(manifest, null, 2) + '\n');
    await writeFile(join(outputDir, manifest.icons.color), icons.Color);
    await writeFile(join(outputDir, manifest.icons.outline), icons.Outline);
    await writeFile(zipPath, appPackage);
    return zipPath;
  }

  private printSummary(manifest: TeamsAppManifest, agentCount: number, zipPath: string): void {
    const lists = manifest.bots[0].commandLists.map((list) => list.commands.length);
    this.log(chalk.green(`\n✓ Teams app package ${manifest.version} is ready.`));
    this.log(`  Agents:            ${agentCount}`);
    this.log(`  Commands per list: ${lists.join(', ')} (${lists.length} list${lists.length === 1 ? '' : 's'})`);
    this.log(`  Scopes:            ${manifest.bots[0].scopes.join(', ')}`);
    this.log(`  File permission:   ${manifest.authorization ? 'requested' : 'not requested'}`);
    this.log(`  Output:            ${zipPath}`);
    this.log('\nUpload the zip in Teams (Apps > Manage your apps > Upload an app) or in the Teams admin center.');
  }
}
