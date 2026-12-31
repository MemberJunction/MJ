/**
 * oclif entry for `mj sync push`. The logic lives in {@link SyncPushPlugin} in
 * `@memberjunction/metadata-sync/plugins`; this subclass only adds the shared-cache clear that must
 * follow a database write, before the plugin's Cleanup() ends the process. Running servers never
 * hear about rows written here, so without the clear they keep serving the old ones.
 *
 * The clear runs only when the push may have changed the database:
 * - A successful push clears unless it reports that it wrote nothing: it was cancelled before
 *   writing, or it created, updated and deleted no rows. Clearing after a no-op push would drop
 *   every server's cache on every deploy for nothing.
 * - A failed push clears only when it left something behind. An atomic push (the default) rolls its
 *   writes back, and `PushAbortedError` says so: `rolledBack`, plus the rows a non-atomic push
 *   committed anyway.
 * - When the outcome cannot be read, the clear still runs: a needless reload is cheaper than a fleet
 *   serving rows that are no longer in the database.
 */
import { Flags } from '@oclif/core';
import type { MJCLIResult, PluginUsage } from '@memberjunction/cli-core';
import { SyncPushPlugin } from '@memberjunction/metadata-sync/plugins';
import { GetDataProvider, GetSystemUser, LoadMJConfig, PushAbortedError } from '@memberjunction/metadata-sync';
import { MetadataOverrideApplierService } from '@memberjunction/core-entities-server';
import {
  BackfillNewlyAddedCatalogAgentAndSkillPermissions,
  SnapshotExistingCatalogAgentsAndSkills,
  type CatalogAgentAndSkillSnapshot,
} from '@memberjunction/open-app-engine';
import { AppendSharedCacheClear, ClearSharedCacheAfterWrite, SKIP_CACHE_CLEAR_ENV } from '../../lib/shared-cache.js';
import type { SharedCacheClearReport } from '../../lib/shared-cache.js';
import { CheckSyncPushLoginRLSExemption, RLSLoginExemptionError } from '../../lib/rls-login-guard.js';

type SyncPushCacheFlags = { 'dry-run'?: boolean; 'skip-cache-clear'?: boolean };

export default class SyncPush extends SyncPushPlugin {
  static flags = {
    ...SyncPushPlugin.flags,
    'skip-cache-clear': Flags.boolean({
      description: `Do not clear the shared Redis cache (REDIS_URL) after pushing. Also: ${SKIP_CACHE_CLEAR_ENV}=1`,
    }),
  };

  static Usage: PluginUsage = {
    ...SyncPushPlugin.Usage,
    flags: [
      ...(SyncPushPlugin.Usage?.flags ?? []),
      { name: '--skip-cache-clear', type: 'boolean', description: 'Do not clear the shared Redis cache after pushing' },
    ],
  };

  /**
   * The catalog agents and skills that existed before this push wrote anything, taken by
   * {@link OnBeforePush}. `undefined` means the hook never ran, which happens only when the push
   * stopped before writing; `null` means it ran and the catalog could not be read.
   */
  private preCatalogSnapshot: CatalogAgentAndSkillSnapshot | null | undefined = undefined;

  protected override async Execute(): Promise<MJCLIResult> {
    const isDryRun = Boolean(this.GetFlags<SyncPushCacheFlags>()['dry-run']);
    if (!isDryRun) {
      await this.assertPushLoginExemptFromRLS();
    }
    this.preCatalogSnapshot = undefined;
    let result: MJCLIResult;
    try {
      result = await super.Execute();
    } catch (error) {
      // Runs after the plugin's rollback, so servers reload whatever the push did commit.
      if (this.failedPushLeftWrites(undefined, error)) {
        const mutated = await this.reconcileMetadataOverridesAfterPush();
        const report = await this.clearSharedCache('mj sync push (failed)', mutated);
        if (report) {
          this.Host.Log(report.Message, report.Ok ? 'info' : 'warn');
        }
      }
      throw error;
    }
    if (!result.success && !this.failedPushLeftWrites(result, undefined)) {
      return result; // rolled back cleanly: nothing in the database changed, so nothing is stale
    }
    if (result.success && this.successfulPushWroteNothing(result)) {
      return result; // cancelled, or a no-op: nothing in the database changed
    }
    const backfillWarnings = isDryRun ? [] : await this.backfillNewCatalogPermissionsAfterPush();
    const withBackfill = backfillWarnings.length > 0 ? { ...result, warnings: [...(result.warnings ?? []), ...backfillWarnings] } : result;
    const mutatedEntities = await this.reconcileMetadataOverridesAfterPush();
    const report = await this.clearSharedCache(result.success ? 'mj sync push' : 'mj sync push (failed)', mutatedEntities);
    return AppendSharedCacheClear(withBackfill, report, this.Host);
  }

  /**
   * Takes the catalog snapshot once the plugin has connected to the database and right before the
   * push writes anything; the provider does not exist before the plugin's Execute() creates it.
   */
  protected override async OnBeforePush(): Promise<void> {
    if (this.GetFlags<SyncPushCacheFlags>()['dry-run']) {
      return;
    }
    try {
      const provider = GetDataProvider();
      this.preCatalogSnapshot = provider ? await SnapshotExistingCatalogAgentsAndSkills(provider, GetSystemUser()) : null;
    } catch (err: unknown) {
      this.Host.Log(`Could not read the catalog agents and skills before the push: ${err instanceof Error ? err.message : String(err)}`, 'warn');
      this.preCatalogSnapshot = null;
    }
  }

  /**
   * Gives newly added catalog agents and skills an Everyone grant (see
   * `BackfillNewlyAddedCatalogAgentAndSkillPermissions`) and returns the warnings to add to the
   * result. Every outcome other than "nothing to do" is reported: a snapshot that could not be
   * taken, an unavailable provider, a grant that failed to save.
   */
  private async backfillNewCatalogPermissionsAfterPush(): Promise<string[]> {
    if (this.preCatalogSnapshot === undefined) {
      return []; // the push stopped before writing, so it added nothing
    }
    const warn = (msg: string): void => this.Host.Log(msg, 'warn');
    try {
      const provider = GetDataProvider();
      if (!provider) {
        const msg = 'Catalog permission backfill skipped: the database provider is no longer available.';
        warn(msg);
        return [msg];
      }
      const outcome = await BackfillNewlyAddedCatalogAgentAndSkillPermissions(provider, this.preCatalogSnapshot, GetSystemUser(), warn);
      return outcome.Warnings;
    } catch (err: unknown) {
      const msg = `Catalog permission backfill failed: ${err instanceof Error ? err.message : String(err)}`;
      warn(msg);
      return [msg];
    }
  }

  /**
   * Refuses to push against a database with active MJ RLS policies unless the login
   * `mj sync push` connects with (`LoadMJConfig().dbUsername`) is exempt. Fails closed: when the
   * configuration cannot be loaded or lacks the fields the push connects with, the check cannot
   * run, so the push is refused rather than attempted unverified.
   */
  private async assertPushLoginExemptFromRLS(): Promise<void> {
    const syncConfig = this.loadSyncConfigForRLSPreflight();
    const missingFields = [
      !syncConfig.dbHost ? 'dbHost (DB_HOST)' : null,
      !syncConfig.dbDatabase ? 'dbDatabase (DB_DATABASE)' : null,
      !syncConfig.dbUsername ? 'dbUsername (DB_USERNAME)' : null,
    ].filter((field): field is string => field !== null);
    if (missingFields.length > 0) {
      throw new RLSLoginExemptionError(
        `Refusing \`mj sync push\`: the RLS login check cannot run because the MetadataSync configuration is missing ${missingFields.join(', ')}. ` +
          `Set DB_HOST, DB_DATABASE, DB_USERNAME and DB_PASSWORD to your CodeGen (mj_rls_bypass) login, or use --dry-run.`
      );
    }
    let rlsExemption: Awaited<ReturnType<typeof CheckSyncPushLoginRLSExemption>>;
    try {
      rlsExemption = await CheckSyncPushLoginRLSExemption(syncConfig);
    } catch (connError: unknown) {
      throw new Error(
        `RLS login preflight failed to verify login '${syncConfig.dbUsername}' on ${syncConfig.dbHost}/${syncConfig.dbDatabase}: ${connError instanceof Error ? connError.message : String(connError)}`,
        { cause: connError }
      );
    }
    if (rlsExemption.CouldNotVerify || (rlsExemption.HasActivePolicies && !rlsExemption.IsLoginExempt) || rlsExemption.ErrorMessage) {
      throw new RLSLoginExemptionError(
        rlsExemption.ErrorMessage ??
          `Metadata sync login '${syncConfig.dbUsername}' cannot safely push against active Row-Level Security policies. Override DB_USERNAME/DB_PASSWORD with your CodeGen bypass login.`
      );
    }
  }

  /** Loads the MetadataSync configuration for the RLS preflight, refusing the push when it cannot. */
  private loadSyncConfigForRLSPreflight(): NonNullable<ReturnType<typeof LoadMJConfig>> {
    let syncConfig: ReturnType<typeof LoadMJConfig>;
    try {
      syncConfig = LoadMJConfig();
    } catch (configError: unknown) {
      throw new RLSLoginExemptionError(
        `Refusing \`mj sync push\`: the RLS login check could not load the MetadataSync configuration ` +
          `(${configError instanceof Error ? configError.message : String(configError)}).`
      );
    }
    // LoadMJConfig() returns null when mj.config.cjs (or MJ_CONFIG_FILE) exists but fails to load,
    // after logging the error; with no config file at all it returns the env-var defaults instead.
    if (!syncConfig) {
      throw new RLSLoginExemptionError(
        'Refusing `mj sync push`: the MetadataSync configuration (mj.config.cjs or MJ_CONFIG_FILE) could not be loaded ' +
          '(see "Error loading MJ config" above for the syntax or load error), so the RLS login check cannot run.'
      );
    }
    return syncConfig;
  }

  /**
   * Dev safeguard (Hook B): leaves PushService write paths untouched and re-applies any pending
   * `MJ: Metadata Overrides` after `mj sync push` writes and BEFORE shared cache clear / fan-out.
   */
  private async reconcileMetadataOverridesAfterPush(): Promise<string[]> {
    const flags = this.GetFlags<SyncPushCacheFlags>();
    if (flags['dry-run']) {
      return [];
    }
    try {
      const provider = GetDataProvider();
      if (!provider) {
        return [];
      }
      const systemUser = GetSystemUser();
      const summary = await MetadataOverrideApplierService.Instance.ApplyPendingOverrides(
        provider,
        systemUser,
        {
          Trigger: 'sync-push',
          Log: (msg) => this.Host.Log(msg, 'info'),
          Warn: (msg) => this.Host.Log(msg, 'warn'),
        },
      );
      return summary.MutatedEntityNames;
    } catch (err: unknown) {
      this.Host.Log(
        `Metadata Override reconciliation after push warned: ${err instanceof Error ? err.message : String(err)}`,
        'warn',
      );
      return [];
    }
  }

  /**
   * Whether a failed push left rows in the database. False only when the outcome positively says
   * the push rolled back and committed nothing; anything unreadable counts as "it may have".
   */
  private failedPushLeftWrites(result: MJCLIResult | undefined, error: unknown): boolean {
    if (error instanceof PushAbortedError) {
      return !error.rolledBack || error.committedWrites.length > 0;
    }
    if (error) {
      return true; // an error the push did not describe
    }
    const data = result?.data as { rolledBack?: boolean; committedOutsideTransaction?: number } | undefined;
    if (typeof data?.rolledBack !== 'boolean') {
      return true;
    }
    return !data.rolledBack || (data.committedOutsideTransaction ?? 0) > 0;
  }

  /**
   * Whether a successful push positively reports that it wrote nothing: it was cancelled before
   * writing, or it created, updated and deleted no rows. A result without those counts counts as
   * "it may have written".
   */
  private successfulPushWroteNothing(result: MJCLIResult): boolean {
    const data = result.data as { cancelled?: boolean; created?: number; updated?: number; deleted?: number } | undefined;
    if (data?.cancelled === true) {
      return true;
    }
    if (typeof data?.created !== 'number' || typeof data.updated !== 'number' || typeof data.deleted !== 'number') {
      return false;
    }
    return data.created + data.updated + data.deleted === 0;
  }

  /** Clears the shared cache unless this was a dry run (which writes nothing). */
  private async clearSharedCache(
    commandName: string,
    mutatedEntityNames?: readonly string[],
  ): Promise<SharedCacheClearReport | null> {
    const flags = this.GetFlags<SyncPushCacheFlags>();
    if (flags['dry-run']) {
      return null;
    }
    return mutatedEntityNames && mutatedEntityNames.length > 0
      ? ClearSharedCacheAfterWrite(commandName, flags['skip-cache-clear'], mutatedEntityNames)
      : ClearSharedCacheAfterWrite(commandName, flags['skip-cache-clear']);
  }
}
