import { Command, Flags } from '@oclif/core';
import { ValidateSqlSchemaIdentifier } from '@memberjunction/metadata-sync/schema-placeholders';
import { GetSkywayConfig, GetValidatedConfig } from '../../config.js';
import { ReadAppliedMigrationState } from '../../lib/db-version.js';

const HISTORY_TABLE_NAME = 'flyway_schema_history';

/**
 * Probes `<schema>.flyway_schema_history` using the current working directory's `.env` and
 * `mj.config.*`, allowing `mj release metadata-migration --dir <repoDir>` to verify target
 * database freshness in the exact same config/env context as `mj migrate` and `mj sync push`.
 */
export default class ReleaseCheckFreshDb extends Command {
  static description =
    'Check whether a target schema has zero applied migrations in flyway_schema_history (fresh generation database guard).';

  static examples = [
    '<%= config.bin %> <%= command.id %> --schema __mj --json',
    '<%= config.bin %> <%= command.id %> --schema acme_crm --json',
  ];

  static flags = {
    schema: Flags.string({
      char: 's',
      description: 'Target SQL schema name to inspect (defaults to configured coreSchema)',
    }),
    json: Flags.boolean({
      description: 'Emit machine-readable JSON output',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(ReleaseCheckFreshDb);
    const config = GetValidatedConfig();
    const targetSchema = ValidateSqlSchemaIdentifier(
      flags.schema ?? config.coreSchema ?? '__mj',
      '--schema',
    );
    const probe = await GetSkywayConfig(config, undefined, targetSchema, undefined);
    const applied = await ReadAppliedMigrationState(
      probe.Provider,
      probe.Migrations.DefaultSchema,
      HISTORY_TABLE_NAME,
    );

    const isFresh = applied === null || applied.AppliedVersions.size === 0;
    const payload = {
      IsFresh: isFresh,
      AppliedCount: applied?.AppliedVersions.size ?? 0,
      HighestVersion: applied?.HighestVersion ?? null,
      TargetSchema: probe.Migrations.DefaultSchema,
      CoreSchema: config.coreSchema ?? '__mj',
      Database: config.dbDatabase,
    };

    if (flags.json) {
      this.log(JSON.stringify(payload));
    } else if (isFresh) {
      this.log(`Database "${payload.Database}" schema "${payload.TargetSchema}" is fresh (0 applied migrations).`);
    } else {
      this.log(
        `Database "${payload.Database}" schema "${payload.TargetSchema}" is NOT fresh (${payload.AppliedCount} applied migration(s), highest: ${payload.HighestVersion ?? 'unknown'}).`,
      );
    }
  }
}
