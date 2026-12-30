/**
 * `mj rls check` — runs the Row-Level Security check that MJAPI runs at startup, and changes nothing.
 *
 * It connects with the MJAPI login (`DB_USERNAME` / `DB_PASSWORD`), because the check also refuses a
 * login that can bypass the policies.
 */
import { Command } from '@oclif/core';
import { AssertRLSEnforcementStartupHealth, ResolveRLSEnforcementRolloutConfig, type GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { GetRawConfig } from '../../config.js';
import { CloseConnectionPool, EnsureProviderInitialized } from '../../utils/open-app-context.js';

interface RLSCheckConfigSection {
  bypassRoleName?: string;
  strictStartupCheck?: boolean;
}

export default class RLSCheck extends Command {
  static description =
    'Run the Row-Level Security check that MJAPI runs at startup, as the MJAPI login (DB_USERNAME / DB_PASSWORD). Read-only. Exits non-zero, with the same message, when MJAPI would refuse to start.';

  static examples = ['<%= config.bin %> <%= command.id %>'];

  async run(): Promise<void> {
    await this.parse(RLSCheck);
    const rawConfig = GetRawConfig().config;
    const { Mode } = ResolveRLSEnforcementRolloutConfig(rawConfig);
    const section = rawConfig?.rlsEnforcement as RLSCheckConfigSection | undefined;
    const bypassRoleName = section?.bypassRoleName ?? 'mj_rls_bypass';

    try {
      const provider = (await EnsureProviderInitialized({ CredentialMode: 'runtime' })) as GenericDatabaseProvider;
      // Logs each error and warning itself.
      const report = await provider.VerifyRLSEnforcementRuntimeHealth(bypassRoleName);
      AssertRLSEnforcementStartupHealth(
        report,
        {
          Mode,
          EnableRLSSessionStamping: provider.EnableRLSSessionStamping,
          StrictStartupCheck: section?.strictStartupCheck,
          BypassRoleName: bypassRoleName,
        },
        (message) => this.warn(message),
      );
      this.log(
        `RLS check: MJAPI can start [mode=${Mode}, login=${report.LoginName}]: status=${report.Status}, ` +
          `activePolicies=${report.ActivePolicyCount}, errors=${report.Errors.length}, warnings=${report.Warnings.length}`,
      );
    } finally {
      await CloseConnectionPool();
    }
  }
}
