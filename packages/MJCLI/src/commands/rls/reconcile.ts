/**
 * `mj rls reconcile` — explicitly reconciles database-level Row-Level Security policies against
 * the current `mj.config.cjs` `rlsEnforcement` configuration (W1 + W5).
 *
 * - `--mode sensitive` (or `all`): creates/updates native RLS policies & view wrappers for every
 *   enabled entity (skipping entities whose live DB `@mj-rls-rule-hash:` already matches).
 * - `--mode off`: drops all MJ-managed `sp_rls_*` / `fn_rls_*` / `pol_rls_*` policies so the
 *   database state matches `mode: 'off'`.
 */
import { Command, Flags } from '@oclif/core';
import {
  CheckDBLoginRLSExemption,
  CheckLivePolymorphicAttachmentTemplates,
  ClosePGConnection,
  configInfo,
  DbPlatform,
  InitializeConfig,
  MjCoreSchema,
  outputDir,
  ReconcileRLSEnforcement,
  RunCodeGenBase,
  VerifyLiveAnchorCutover,
  type AnchorCutoverEntityRecord,
  type RLSTemplateFilterRecord,
} from '@memberjunction/codegen-lib';
import {
  RecordAccessEngine,
  type RecordAccessDriftReport,
  type RecordAccessRebuildResult,
} from '@memberjunction/core-entities-server';

export default class RLSReconcile extends Command {
  static description =
    'Reconcile database-level Row-Level Security policies and verify or rebuild projected RecordAccessGrant / RecordHierarchyClosure tables.';

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --mode off',
    '<%= config.bin %> <%= command.id %> --bypass-role mj_rls_bypass',
    '<%= config.bin %> <%= command.id %> --check-grants',
    '<%= config.bin %> <%= command.id %> --check-rls-templates',
    '<%= config.bin %> <%= command.id %> --verify-anchor-cutover',
    '<%= config.bin %> <%= command.id %> --rebuild-grants --entity "MJ: Collections" --commit-model',
  ];

  static flags = {
    mode: Flags.string({
      char: 'm',
      options: ['off', 'sensitive', 'all'],
      description:
        'Must match rlsEnforcement.mode in mj.config.cjs (prevents config/DB drift). Exception: --mode off is always allowed as a recovery tool to drop live policies.',
    }),
    'bypass-role': Flags.string({
      description: 'Database role name granted RLS bypass (defaults to mj.config.cjs rlsEnforcement.bypassRoleName or mj_rls_bypass)',
    }),
    'skip-classify': Flags.boolean({
      default: false,
      description: 'Skip re-classifying MJ: Row Level Security Filters metadata records before reconciling DDL',
    }),
    'check-grants': Flags.boolean({
      default: false,
      description: 'Read-only check comparing ACL sources and hierarchy parents against RecordAccessGrant / RecordHierarchyClosure counts and checksums; exits non-zero on drift.',
    }),
    'rebuild-grants': Flags.boolean({
      default: false,
      description: 'Rebuild Tier-1 Core grant/hierarchy projections and all registered Tier-2 IRecordAccessProjector handlers inside a transaction.',
    }),
    entity: Flags.string({
      description: 'Optional entity name scoping --check-grants, --rebuild-grants, and --commit-model to one entity.',
    }),
    'commit-model': Flags.boolean({
      default: false,
      description: 'Requires --rebuild-grants. After grant parity passes cleanly, flips eligible entity RecordAccessModel values to RecordGrant.',
    }),
    'check-rls-templates': Flags.boolean({
      default: false,
      description: 'Verify RowLevelSecurityFilter rows generated from polymorphic attachment templates against canonical template hashes; exits non-zero on drift.',
    }),
    'verify-anchor-cutover': Flags.boolean({
      default: false,
      description: 'Verify no active entity uses LegacyRowFilter unless covered by Option (b) LegacyRowFilterTargets on all anchor templates; exits non-zero when blocked.',
    }),
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(RLSReconcile);
    InitializeConfig(process.cwd());

    const checkGrants = Boolean(flags['check-grants']);
    const rebuildGrants = Boolean(flags['rebuild-grants']);
    const commitModel = Boolean(flags['commit-model']);
    const checkRlsTemplates = Boolean(flags['check-rls-templates']);
    const verifyAnchorCutover = Boolean(flags['verify-anchor-cutover']);
    const entityFilter = flags.entity?.trim() || undefined;

    if (commitModel && !rebuildGrants) {
      this.error('--commit-model requires --rebuild-grants so grant parity is rebuilt and verified before flipping RecordAccessModel.');
    }
    if (entityFilter && !checkGrants && !rebuildGrants) {
      this.error('--entity requires --check-grants or --rebuild-grants.');
    }

    const configuredMode: 'off' | 'sensitive' | 'all' = configInfo.rlsEnforcement?.mode ?? 'sensitive';
    const requestedMode = flags.mode as 'off' | 'sensitive' | 'all' | undefined;
    const runPolicyReconcile =
      (!checkGrants && !rebuildGrants && !checkRlsTemplates && !verifyAnchorCutover) ||
      requestedMode !== undefined;

    if (runPolicyReconcile && requestedMode && requestedMode !== configuredMode) {
      if (requestedMode === 'off') {
        this.warn(
          `Recovery mode: dropping live MJ RLS policies while mj.config.cjs still has rlsEnforcement.mode='${configuredMode}'. ` +
            `Update mj.config.cjs to \`rlsEnforcement: { mode: 'off' }\` before restarting MJAPI.`
        );
      } else {
        this.error(
          `Refusing \`mj rls reconcile --mode ${requestedMode}\` because mj.config.cjs currently specifies rlsEnforcement.mode='${configuredMode}'.\n` +
            `Enabling database RLS policies without updating mj.config.cjs leaves MJAPI without session identity stamping (ordinary reads return 0 rows).\n` +
            `Update mj.config.cjs first:\n` +
            `  rlsEnforcement: { mode: '${requestedMode}' }\n` +
            `Then re-run \`mj rls reconcile\`. (Use \`mj rls reconcile --mode off\` only as an explicit recovery tool to drop live policies.)`
        );
      }
    }

    const effectiveMode = requestedMode ?? configuredMode;
    const bypassRoleName = flags['bypass-role'] ?? configInfo.rlsEnforcement?.bypassRoleName ?? 'mj_rls_bypass';
    const sqlOutputDir = outputDir('SQL', false) ?? null;

    const codeGen = new RunCodeGenBase();
    const dataSource = await codeGen.SetupDataSource();
    try {
      const activePlatform: 'sqlserver' | 'postgresql' = DbPlatform() === 'postgresql' ? 'postgresql' : 'sqlserver';

      if (runPolicyReconcile) {
        if (effectiveMode !== 'off') {
          const check = await CheckDBLoginRLSExemption(dataSource.connection, activePlatform, bypassRoleName, {
            RequireExemptionEvenWithoutPolicies: true,
          });
          if (!check.IsLoginExempt) {
            this.error(check.ErrorMessage ?? 'Database login is not exempt from Row-Level Security policies.');
          }
        }

        const allowDropPolicies = requestedMode === 'off' || effectiveMode !== 'off';
        const result = await ReconcileRLSEnforcement(
          dataSource.provider,
          dataSource.currentUser,
          {
            ...configInfo.rlsEnforcement,
            mode: effectiveMode,
            bypassRoleName,
            classifyFilters: !flags['skip-classify'],
          },
          sqlOutputDir,
          dataSource.connection,
          {
            AllowDropPolicies: allowDropPolicies,
          }
        );

        const decl = result.DeclarativeTriggers;
        const declSummary = decl
          ? `, declarativeApplied=${decl.TriggersApplied.length}, declarativeSkipped=${decl.TriggersSkippedUnchanged.length}, declarativeDropped=${decl.TriggersDropped.length}`
          : '';
        this.log(
          `RLS reconcile complete [mode=${effectiveMode}, platform=${activePlatform}]: ` +
            `applied=${result.PoliciesApplied.length}, skippedUnchanged=${result.PoliciesSkippedUnchanged.length}, ` +
            `dropped=${result.PoliciesDropped.length}, failedApply=${result.FailedApplyEntities.length}${declSummary}`
        );
        if (result.Warnings.length > 0) {
          for (const w of result.Warnings) {
            this.warn(w);
          }
        }
        if (!result.Success || result.FailedApplyEntities.length > 0) {
          this.error(
            `RLS reconciliation reported errors (failedApply=${result.FailedApplyEntities.join(', ') || 'none'}).`
          );
        }
      }

      if (rebuildGrants) {
        const rebuildRes = await RecordAccessEngine.Instance.ReconcileAll(
          dataSource.currentUser,
          { EntityName: entityFilter, CommitModel: commitModel },
          dataSource.provider
        );
        this.reportGrantRebuildResult(rebuildRes, activePlatform);
        if (!rebuildRes.Success) {
          this.error(
            `RecordAccess grant rebuild failed: ${rebuildRes.Errors.join('; ') || 'see diagnostics above.'}`
          );
        }
      }

      if (checkGrants) {
        const driftReport = await RecordAccessEngine.Instance.CheckGrants(
          dataSource.currentUser,
          { EntityName: entityFilter },
          dataSource.provider
        );
        this.reportGrantDrift(driftReport, activePlatform);
        if (!driftReport.Healthy) {
          this.error(
            `RecordAccess grant drift detected (missing=${driftReport.TotalMissing}, orphaned=${driftReport.TotalOrphaned}, stale=${driftReport.TotalStale}). ` +
              `Run \`mj rls reconcile --rebuild-grants\` to repair projected grants.`
          );
        }
      }

      if (checkRlsTemplates) {
        const templateReport = await CheckLivePolymorphicAttachmentTemplates({
          Platform: activePlatform,
          Conn: dataSource.connection,
          Provider: dataSource.provider as { RowLevelSecurityFilters?: readonly RLSTemplateFilterRecord[] },
          CoreSchema: MjCoreSchema() || '__mj',
        });
        this.log(
          `RLS template verification [${activePlatform}]: healthy=${templateReport.Healthy}, ` +
            `checked=${templateReport.CheckedCount}, passed=${templateReport.PassedCount}, drifted=${templateReport.Drifted.length}`
        );
        for (const d of templateReport.Drifted) {
          this.warn(`RLS template drift in '${d.FilterName}': ${d.Reasons.join('; ')}`);
        }
        if (!templateReport.Healthy) {
          this.error(
            `RLS template verification failed (${templateReport.Drifted.length} drifted filter(s)). ` +
              `Regenerate affected RowLevelSecurityFilter rows with GeneratePolymorphicAttachmentFilter.`
          );
        }
      }

      if (verifyAnchorCutover) {
        const cutoverReport = await VerifyLiveAnchorCutover({
          Platform: activePlatform,
          Conn: dataSource.connection,
          Provider: dataSource.provider as {
            Entities?: readonly AnchorCutoverEntityRecord[];
            RowLevelSecurityFilters?: readonly RLSTemplateFilterRecord[];
          },
          CoreSchema: MjCoreSchema() || '__mj',
        });
        this.log(
          `Anchor cutover verification [${activePlatform}]: canCutover=${cutoverReport.CanCutover}, ` +
            `legacyRowFilterEntities=${cutoverReport.LegacyRowFilterEntities.length}, ` +
            `templatesChecked=${cutoverReport.TemplateCheck.CheckedCount}, ` +
            `uncoveredTemplates=${cutoverReport.UncoveredTemplates.length}`
        );
        for (const err of cutoverReport.Errors) {
          this.warn(err);
        }
        if (!cutoverReport.CanCutover) {
          this.error(
            `Anchor cutover verification failed (${cutoverReport.Errors.length} blocker(s)): ${cutoverReport.Errors.join('; ')}`
          );
        }
      }
    } finally {
      const disposable = dataSource.provider as { Dispose?: () => Promise<void> };
      if (typeof disposable.Dispose === 'function') {
        await disposable.Dispose();
      }
      if (DbPlatform() === 'postgresql') {
        await ClosePGConnection();
      } else {
        const conn = dataSource.connection as { Pool?: { close?: () => Promise<void> } } | undefined;
        if (typeof conn?.Pool?.close === 'function') {
          await conn.Pool.close();
        }
      }
    }
  }

  private reportGrantRebuildResult(result: RecordAccessRebuildResult, platform: string): void {
    const coreUpserted = result.CoreResults.reduce((acc, r) => acc + r.GrantsUpserted, 0);
    const coreDeleted = result.CoreResults.reduce((acc, r) => acc + r.GrantsDeleted, 0);
    const projUpserted = result.ProjectorResults.reduce((acc, r) => acc + r.GrantsUpserted, 0);
    const projDeleted = result.ProjectorResults.reduce((acc, r) => acc + r.GrantsDeleted, 0);
    this.log(
      `RecordAccess grant rebuild [${platform}${result.EntityFilter ? `, entity=${result.EntityFilter}` : ''}]: ` +
        `coreUpserted=${coreUpserted}, coreDeleted=${coreDeleted}, ` +
        `projectorHandlers=${result.ProjectorResults.length}, projectorUpserted=${projUpserted}, projectorDeleted=${projDeleted}, ` +
        `committedModels=[${result.ModelCommittedEntities.join(', ') || 'none'}]`
    );
    for (const w of result.Warnings) {
      this.warn(w);
    }
    for (const e of result.Errors) {
      this.warn(`Grant rebuild error: ${e}`);
    }
  }

  private reportGrantDrift(report: RecordAccessDriftReport, platform: string): void {
    const driftedSources = report.Sources.filter((s) => s.HasDrift);
    this.log(
      `RecordAccess grant drift check [${platform}${report.EntityFilter ? `, entity=${report.EntityFilter}` : ''}]: ` +
        `healthy=${report.Healthy}, sources=${report.Sources.length}, drifted=${driftedSources.length}, ` +
        `missing=${report.TotalMissing}, orphaned=${report.TotalOrphaned}, stale=${report.TotalStale}`
    );
    for (const s of driftedSources) {
      this.warn(
        `Drift in ${s.SourceName}: expected=${s.ExpectedCount}, actual=${s.ActualCount}, ` +
          `missing=${s.MissingCount}, orphaned=${s.OrphanedCount}, stale=${s.StaleCount}`
      );
    }
    for (const e of report.Errors) {
      this.warn(`Drift check error: ${e}`);
    }
  }
}
