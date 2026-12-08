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
  ClosePGConnection,
  configInfo,
  DbPlatform,
  InitializeConfig,
  outputDir,
  ReconcileRLSEnforcement,
  RunCodeGenBase,
} from '@memberjunction/codegen-lib';

export default class RLSReconcile extends Command {
  static description =
    'Reconcile database-level Row-Level Security policies (create, update, or drop) to match rlsEnforcement.mode without running full CodeGen.';

  static examples = [
    '<%= config.bin %> <%= command.id %>',
    '<%= config.bin %> <%= command.id %> --mode off',
    '<%= config.bin %> <%= command.id %> --bypass-role mj_rls_bypass',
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
  };

  async run(): Promise<void> {
    const { flags } = await this.parse(RLSReconcile);
    InitializeConfig(process.cwd());

    const configuredMode: 'off' | 'sensitive' | 'all' = configInfo.rlsEnforcement?.mode ?? 'sensitive';
    const requestedMode = flags.mode as 'off' | 'sensitive' | 'all' | undefined;

    // Prevent config/DB divergence: enabling or changing enforcement via --mode without updating
    // mj.config.cjs would leave MJAPI without session stamping (reads return 0 rows) and leave
    // subsequent mj codegen runs disagreeing with the live DB. Only `--mode off` is permitted as
    // an explicit recovery tool when mj.config.cjs still specifies a different mode.
    if (requestedMode && requestedMode !== configuredMode) {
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
      // When enabling or keeping policies (mode !== 'off'), require an exempt login BEFORE creating
      // any policies — even on first enable when 0 policies exist yet (prevents locking out future
      // migrate, sync push, and codegen runs). Dropping policies (`--mode off`) is allowed with DDL
      // privileges so operators can always recover.
      if (effectiveMode !== 'off') {
        const check = await CheckDBLoginRLSExemption(dataSource.connection, activePlatform, bypassRoleName, {
          RequireExemptionEvenWithoutPolicies: true,
        });
        if (!check.IsLoginExempt) {
          this.error(check.ErrorMessage ?? 'Database login is not exempt from Row-Level Security policies.');
        }
      }

      // Dropping all policies when mode === 'off' requires explicit `--mode off`.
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

      this.log(
        `RLS reconcile complete [mode=${effectiveMode}, platform=${activePlatform}]: ` +
          `applied=${result.PoliciesApplied.length}, skippedUnchanged=${result.PoliciesSkippedUnchanged.length}, ` +
          `dropped=${result.PoliciesDropped.length}, failedApply=${result.FailedApplyEntities.length}`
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
    } finally {
      const disposable = dataSource.provider as { Dispose?: () => Promise<void> };
      if (typeof disposable.Dispose === 'function') {
        await disposable.Dispose();
      }
      if (DbPlatform() === 'postgresql') {
        await ClosePGConnection();
      }
    }
  }
}
