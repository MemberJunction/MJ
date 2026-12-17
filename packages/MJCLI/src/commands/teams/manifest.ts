import { Command, Flags, type Interfaces } from '@oclif/core';
import chalk from 'chalk';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MessagingAppEngine } from '@memberjunction/core-entities';
import {
  BuildMessagingAppPackage,
  BuildMessagingAppPackageContent,
  DEFAULT_TEAMS_SCOPES,
  DefaultTeamsIconPaths,
  MANIFEST_FILE_NAME,
  RESERVED_COMMANDS,
  SelectManifestAgents,
  type MessagingAppPackageContent,
  type TeamsAppManifest,
  type TeamsAppScope,
} from '@memberjunction/teams-app-manifest';
import { GetRawConfig } from '../../config.js';
import { BuildContextUser, CloseConnectionPool, EnsureProviderInitialized } from '../../utils/open-app-context.js';
import {
  FindRecordApp,
  LoadActiveAgents,
  MissingFlagsForFlagsOnlyMode,
  OverridesFromFlags,
  ReadTeamsAppSettings,
  type TeamsAppSettings,
} from '../../lib/teams-manifest.js';

interface IconFlags {
  Color?: Uint8Array;
  Outline?: Uint8Array;
}

type ManifestFlags = Interfaces.InferredFlags<typeof TeamsManifest.flags>;

const SCOPE_OPTIONS: readonly TeamsAppScope[] = ['personal', 'team', 'groupChat'];

/**
 * CLI command: `mj teams manifest`.
 *
 * Makes the Microsoft Teams app package of a Teams MessagingApp record (the All Agents app, or with
 * `--agent` the app assigned to that agent): manifest.json, the two icons, and the zip to upload in Teams.
 */
export default class TeamsManifest extends Command {
  static description =
    'Make the Microsoft Teams app package (manifest.json, icons and zip) of a Teams MessagingApp record: the All Agents app, or with --agent the app of one agent. ' +
    'The app version goes up by one patch number each time, or use --app-version. Other flags override the record values for this run. ' +
    'With --external-app-id, builds an All Agents app from flags only.';

  static examples = [
    '<%= config.bin %> teams manifest',
    '<%= config.bin %> teams manifest --agent "Sage"',
    '<%= config.bin %> teams manifest --external-app-id 11111111-2222-3333-4444-555555555555 --app-version 1.0.0 --developer-name "Example Org" --website-url https://example.org --privacy-url https://example.org/privacy --terms-url https://example.org/terms',
  ];

  static flags = {
    'app-version': Flags.string({ description: 'App version, MAJOR.MINOR.PATCH. Default: stored version plus one patch number' }),
    output: Flags.string({ char: 'o', description: 'Folder for manifest.json, the icons and the zip', default: './teams-app' }),
    agent: Flags.string({ description: 'Build the app assigned to this agent. Default: the All Agents app' }),
    'external-app-id': Flags.string({
      description:
        'Microsoft App ID of the Azure Bot. Builds an All Agents app from flags only, without database records. Needs --app-version and the publisher flags',
    }),
    'app-id': Flags.string({ description: 'Teams app ID (a GUID). Default: ExternalAppID' }),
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
      description: `Where people can use the app. Repeat for more than one. Default: Configuration scopes, else ${DEFAULT_TEAMS_SCOPES.join(', ')}`,
      options: SCOPE_OPTIONS,
      multiple: true,
    })(),
    'exclude-agent': Flags.string({ description: 'Agent name to leave out of the command menu. Repeat for more than one', multiple: true }),
    'file-upload-permission': Flags.boolean({
      description:
        'Ask for File.ReadWriteSelected.User so the app can read files people attach. Teams refuses this permission before 15 January 2027',
      allowNo: false,
    }),
    'color-icon': Flags.string({ description: "Path of a 192x192 color PNG. Default: made from the agent's logo or Font Awesome icon, else the MemberJunction icon" }),
    'outline-icon': Flags.string({ description: "Path of a 32x32 white-on-transparent PNG. Default: made from the agent's logo or Font Awesome icon, else the MemberJunction icon" }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(TeamsManifest);
    try {
      const settings = ReadTeamsAppSettings(GetRawConfig().config);
      const icons = await this.readIconFlags(flags);
      const content = flags['external-app-id']
        ? await this.buildFromFlags(flags, flags['external-app-id'], settings, icons)
        : await this.buildFromRecords(flags, settings, icons);
      const zipPath = await this.writeOutput(resolve(flags.output), content);
      this.printSummary(content.Manifest, zipPath, content.Warnings);
    } catch (error) {
      this.error(error instanceof Error ? error.message : String(error));
    } finally {
      await CloseConnectionPool();
    }
  }

  /** Records mode: the All Agents app, or the Assigned Agents app for `--agent`. Saves the incremented version. */
  private async buildFromRecords(flags: ManifestFlags, settings: TeamsAppSettings, icons: IconFlags): Promise<MessagingAppPackageContent> {
    const provider = await EnsureProviderInitialized();
    const contextUser = await BuildContextUser();
    await MessagingAppEngine.Instance.Config(false, contextUser, provider);
    await AIEngineBase.Instance.Config(false, contextUser, provider);
    const appID = FindRecordApp(
      MessagingAppEngine.Instance.Apps,
      MessagingAppEngine.Instance.AppAgents,
      flags.agent,
      AIEngineBase.Instance.Agents,
    );
    return BuildMessagingAppPackage(appID, contextUser, provider, {
      ValidDomains: flags['valid-domain'] ?? [],
      AllowedAgentIDs: settings.AllowedAgentIDs,
      ExcludeAgentNames: flags['exclude-agent'] ?? [],
      Overrides: OverridesFromFlags(flags, icons),
    });
  }

  /** Flags-only mode: builds an All Agents app from flags, without MessagingApp records. */
  private async buildFromFlags(
    flags: ManifestFlags,
    externalAppId: string,
    settings: TeamsAppSettings,
    icons: IconFlags
  ): Promise<MessagingAppPackageContent> {
    if (flags.agent) {
      throw new Error('--agent works only without --external-app-id.');
    }
    const missing = MissingFlagsForFlagsOnlyMode(flags);
    if (missing.length > 0) {
      throw new Error(`--external-app-id needs these flags too: ${missing.join(', ')}.`);
    }
    const agents = SelectManifestAgents(await LoadActiveAgents(await BuildContextUser()), settings.AllowedAgentIDs, flags['exclude-agent'] ?? []);
    const defaults = DefaultTeamsIconPaths();
    return BuildMessagingAppPackageContent({
      App: { ExternalAppID: externalAppId, RoutingMode: 'All Agents', Configuration: { AppVersion: flags['app-version'] ?? undefined } },
      SingleAgent: null,
      MenuAgents: agents.map((agent) => ({ Name: agent.Name ?? '', Description: agent.Description })),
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

  private async writeOutput(outputDir: string, content: MessagingAppPackageContent): Promise<string> {
    const zipPath = join(outputDir, content.FileName);
    await mkdir(outputDir, { recursive: true });
    await writeFile(join(outputDir, MANIFEST_FILE_NAME), JSON.stringify(content.Manifest, null, 2) + '\n');
    await writeFile(join(outputDir, content.Manifest.icons.color), content.ColorIcon);
    await writeFile(join(outputDir, content.Manifest.icons.outline), content.OutlineIcon);
    await writeFile(zipPath, content.Zip);
    return zipPath;
  }

  private printSummary(manifest: TeamsAppManifest, zipPath: string, warnings: readonly string[] = []): void {
    const lists = manifest.bots[0].commandLists.map((list) => list.commands.length);
    const agentCommands = manifest.bots[0].commandLists.flatMap((list) => list.commands).length - RESERVED_COMMANDS.length;
    this.log(chalk.green(`\n✓ Teams app package ${manifest.version} is ready.`));
    this.log(`  App:               ${manifest.name.short}`);
    this.log(`  Agent commands:    ${Math.max(agentCommands, 0)}`);
    this.log(`  Commands per list: ${lists.join(', ')} (${lists.length} list${lists.length === 1 ? '' : 's'})`);
    this.log(`  Scopes:            ${manifest.bots[0].scopes.join(', ')}`);
    this.log(`  File permission:   ${manifest.authorization ? 'requested' : 'not requested'}`);
    this.log(`  Output:            ${zipPath}`);
    for (const warning of warnings) {
      this.log(chalk.yellow(`  Warning:           ${warning}`));
    }
    this.log('\nUpload the zip in Teams (Apps > Manage your apps > Upload an app) or in the Teams admin center.');
  }
}
