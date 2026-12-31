import { Command, Flags } from '@oclif/core';
import { DEFAULT_SCRUB_BATCH_SIZE, RecordChangeEncryptionScrubber, type RecordChangeScrubResult } from '@memberjunction/encryption';
import { CloseConnectionPool, EnsureProviderInitialized } from '../../utils/open-app-context.js';

/**
 * CLI command: `mj encrypt scrub-record-changes`.
 *
 * Scans `MJ: Record Changes` for entities with own or IS-A inherited encrypted fields and
 * replaces encrypted field values stored in history with the `[!ENCRYPTED$]` placeholder,
 * keeping stored encrypted forms. Runs as a dry-run preview unless `--commit` is passed.
 * Exits with an error when any row could not be handled, listing those rows' IDs.
 */
export default class EncryptScrubRecordChanges extends Command {
  static description = 'Replace encrypted field values stored in MJ: Record Changes history with a placeholder';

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
      description: 'Write the updated rows to the database (omit for dry-run preview). Cannot be undone; back up the database first',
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
        this.logSummary(result);
      }

      if (!result.Success || result.RowsFailed > 0) {
        this.error(result.ErrorMessage ?? `Scrub completed with ${result.RowsFailed} failed row(s).`);
      }
    } finally {
      await CloseConnectionPool();
    }
  }

  private logSummary(result: RecordChangeScrubResult): void {
    this.log(
      `[encrypt scrub-record-changes] DryRun=${result.DryRun} | Scanned=${result.RowsScanned} | NeedingScrub=${result.RowsNeedingScrub} | Scrubbed=${result.RowsScrubbed} | Failed=${result.RowsFailed}`,
    );
    for (const e of result.Entities) {
      if (e.RowsScanned > 0 || e.RowsNeedingScrub > 0 || e.RowsFailed > 0) {
        this.log(
          `  - ${e.EntityName}: scanned=${e.RowsScanned}, needing=${e.RowsNeedingScrub}, scrubbed=${e.RowsScrubbed}, failed=${e.RowsFailed}`,
        );
      }
      if (e.FailedRecordChangeIDs.length > 0) {
        this.log(`    failed record change IDs: ${e.FailedRecordChangeIDs.join(', ')}`);
      }
    }
  }
}
