import { Command, Flags } from '@oclif/core';
import { readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import fg from 'fast-glob';
import ora from 'ora-classic';
import { dirname } from 'node:path';
import { BumpPackageJsonContent } from '../../lib/bump-package-json.js';
import { BumpPnpmWorkspaceOverrides } from '../../lib/bump-pnpm-workspace-overrides.js';

// https://semver.org/#is-there-a-suggested-regular-expression-regex-to-check-a-semver-string
const semverRegex =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const tagSchema = z
  .string()
  .optional()
  .transform((tag) => tag?.replace(/^v/, ''))
  .refine((tag) => !tag || semverRegex.test(tag));

/**
 * No-op used to suppress logging output
 * @returns No return value
 */
const suppressLogging = () => null;

export default class Bump extends Command {
  static description = 'Bumps MemberJunction dependency versions in package.json and pnpm-workspace.yaml overrides';

  static examples = [
    {
      command: '<%= config.bin %> <%= command.id %>',
      description:
        "Bump all @memberjunction/* dependencies in the current directory's package.json and pnpm-workspace.yaml overrides to the CLI version",
    },
    {
      command: '<%= config.bin %> <%= command.id %> -rdv',
      description: 'Preview all recursive package and pnpm-workspace.yaml override bumps without writing any changes.',
    },
    {
      command: '<%= config.bin %> <%= command.id %> -rqt v2.10.0 | xargs -n1 -I{} npm install --prefix {}',
      description:
        'Recursively bump all @memberjunction/* dependencies in all packages to version v2.10.0 and output only the paths containing the updated package.json files. Pipe the output to xargs to run npm install in each directory and update the package-lock.json files as well.',
    },
  ];

  static flags = {
    verbose: Flags.boolean({ char: 'v', description: 'Enable additional logging' }),
    recursive: Flags.boolean({ char: 'r', description: 'Bump version in current directory and all subdirectories' }),
    tag: Flags.string({ char: 't', description: 'Version tag to bump target for bump (e.g. v2.10.0), defaults to the CLI version' }),
    quiet: Flags.boolean({ char: 'q', description: 'Only output paths for updated packages' }),
    dry: Flags.boolean({ char: 'd', description: 'Dry run, do not write changes to package.json or pnpm-workspace.yaml files' }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(Bump);
    const verboseLogger = flags.verbose && !flags.quiet ? this.log.bind(this) : suppressLogging;
    const normalLogger = flags.quiet ? suppressLogging : this.log.bind(this);
    const quietLogger = flags.quiet ? this.log.bind(this) : suppressLogging;

    // Get the target version from the tag flag or the CLI version
    const tagArgument = tagSchema.safeParse(flags.tag);
    if (flags.tag && tagArgument.success === false) {
      this.error(`Invalid tag argument: '${flags.tag}'; must be a valid semver version string (e.g. v2.10.0)`);
    }

    const targetVersion: string =
      flags.tag && tagArgument.success && tagArgument.data ? tagArgument.data : this.config.pjson.version;
    normalLogger(`Bumping all @memberjunction/* dependencies to version ${targetVersion}`);

    flags.recursive && normalLogger('Recursively updating all package.json and pnpm-workspace.yaml files');

    // get list of package.json and pnpm-workspace.yaml files to edit
    const packageJsonFiles = fg.sync(`${flags.recursive ? '**/' : ''}package.json`, { ignore: ['**/node_modules/**'] });
    const pnpmWorkspaceFiles = fg.sync(`${flags.recursive ? '**/' : ''}pnpm-workspace.yaml`, { ignore: ['**/node_modules/**'] });
    if (packageJsonFiles.length === 0) {
      this.error('No package.json files found');
    }

    if (flags.dry) {
      normalLogger('Dry run, no changes will be made to package.json or pnpm-workspace.yaml files');
    }

    const skipped = [];
    const emittedQuietDirs = new Set<string>();
    const updatedRootNpmOverrides = new Set<string>();
    const banner = 'Bumping packages... ';
    const spinner = ora(banner);
    spinner.start();
    normalLogger('');

    try {
      for (let i = 0; i < packageJsonFiles.length; i++) {
        const relPackageJson = packageJsonFiles[i];
        const packageJson = `./${relPackageJson}`;
        const packageJsonContents = readFileSync(packageJson, 'utf-8');
        const bumpResult = BumpPackageJsonContent(packageJsonContents, targetVersion);
        if (!bumpResult.Changed) {
          skipped.push(packageJson);
          continue;
        }

        const dir = dirname(packageJson);
        verboseLogger(`\tBumping ${dir}`);
        spinner.text = `${banner} ${i + 1 - skipped.length}/${packageJsonFiles.length - skipped.length}`;

        if (!flags.dry) {
          writeFileSync(packageJson, bumpResult.Content, 'utf-8');
        }

        if (relPackageJson === 'package.json') {
          for (const pkgName of bumpResult.UpdatedTopLevelOverrides) {
            updatedRootNpmOverrides.add(pkgName);
          }
        }

        // In quiet mode, we only output the paths of the updated package.json files so they can be piped to another command
        if (!emittedQuietDirs.has(dir)) {
          emittedQuietDirs.add(dir);
          quietLogger(dir);
        }
      }

      let updatedWorkspaceYamls = 0;
      for (const relYaml of pnpmWorkspaceFiles) {
        const yamlPath = `./${relYaml}`;
        const yamlContents = readFileSync(yamlPath, 'utf-8');
        const bumpResult = BumpPnpmWorkspaceOverrides(yamlContents, targetVersion, yamlPath);
        for (const warning of bumpResult.Warnings) {
          this.warn(warning);
        }
        if (!bumpResult.Changed) {
          continue;
        }

        updatedWorkspaceYamls++;
        verboseLogger(`\tBumping ${bumpResult.UpdatedCount} @memberjunction/* override(s) in ${yamlPath}`);
        if (!flags.dry) {
          writeFileSync(yamlPath, bumpResult.Content, 'utf-8');
        }

        const dir = dirname(yamlPath);
        if (!emittedQuietDirs.has(dir)) {
          emittedQuietDirs.add(dir);
          quietLogger(dir);
        }
      }

      const yamlSuffix = updatedWorkspaceYamls > 0 ? ` and ${updatedWorkspaceYamls} pnpm-workspace.yaml file(s)` : '';
      spinner.succeed(`Bumped ${packageJsonFiles.length - skipped.length}/${packageJsonFiles.length} packages${yamlSuffix}`);

      if (updatedRootNpmOverrides.size > 0) {
        const pinnedPackages = [...updatedRootNpmOverrides].sort().join(' ');
        normalLogger('');
        normalLogger(
          `Updated @memberjunction/* pins in root package.json overrides. On npm, 'npm install' does not re-resolve lockfile entries when only overrides change. Run:`,
        );
        normalLogger(`  npm update ${pinnedPackages}`);
      }
    } catch (error) {
      spinner.fail();
      this.error(error instanceof Error ? error : 'Command failed');
    }
  }
}
