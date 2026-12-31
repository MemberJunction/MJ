import { Command, Flags } from '@oclif/core';
import { RecordChangeEncryptionScrubber } from '@memberjunction/encryption';
import { CloseConnectionPool, EnsureProviderInitialized } from '../../utils/open-app-context.js';

const DEFAULT_SCRUB_BATCH_SIZE = 200; // Default keyset page size for CLI scrub command

/**
 * CLI command: `mj encrypt scrub-record-changes`.
 *
 * Scans `MJ: Record Changes` for entities with own or IS-A inherited encrypted fields
 * and scrubs historical clear-text values to `[!ENCRYPTED$]` while preserving valid ciphertext.
 * Runs in dry-run preview mode by default unless `--commit` is explicitly passed.
 */
export default class EncryptScrubRecordChanges extends Command {
  static description = 'Scrub historical plaintext values of encrypted fields from MJ: Record Changes';

  static examples = [
    '<%= config.bin %> encrypt scrub-record-changes',
    '<%= config.bin %> encrypt scrub-record-changes --entity "MJ: Credentials" --commit',
    '<%= config.bin %> encrypt scrub-record-changes --commit --batch-size 500 --json',
  ];

  static flags = {
    entity: Flags.string({ description: 'Optional entity name to scope the scrub (includes IS-A descendants)' }),
    'batch-size': Flags.integer({
      description: 'Keyset batch size per page (1..10000)',
      default: DEFAULT_SCRUB_BATCH_SIZE,
    }),
    commit: Flags.boolean({
      description: 'Persist scrubbed rows to the database (omit for dry-run preview)',
      default: false,
    }),
    json: Flags.boolean({
      description: 'Emit machine-readable JSON summary',
      default: false,
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(EncryptScrubRecordChanges);
    try {
      const provider = await EnsureProviderInitialized();
      const scrubber = new RecordChangeEncryptionScrubber();
      const result = await scrubber.Scrub(provider, {
        DryRun: !flags.commit,
        BatchSize: flags['batch-size'],
        EntityName: flags.entity,
      });

      if (flags.json) {
        this.log(JSON.stringify(result, null, 2));
      } else {
        this.log(
          `[encrypt scrub-record-changes] DryRun=${result.DryRun} | Scanned=${result.RowsScanned} | NeedingScrub=${result.RowsNeedingScrub} | Scrubbed=${result.RowsScrubbed} | Failed=${result.RowsFailed}`,
        );
        for (const e of result.Entities) {
          if (e.RowsScanned > 0 || e.RowsNeedingScrub > 0 || e.RowsFailed > 0) {
            this.log(
              `  - ${e.EntityName}: scanned=${e.RowsScanned}, needing=${e.RowsNeedingScrub}, scrubbed=${e.RowsScrubbed}, failed=${e.RowsFailed}`,
            );
          }
        }
      }

      if (!result.Success || result.RowsFailed > 0) {
        this.error(result.ErrorMessage ?? `Scrub completed with ${result.RowsFailed} failed row(s).`);
      }
    } finally {
      await CloseConnectionPool();
    }
  }
}
