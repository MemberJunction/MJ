import { LogError, type RLSEnforcementMode } from '@memberjunction/core';
import type { RLSEnforcementHealthReport } from '@memberjunction/generic-database-provider';

/**
 * Configuration inputs evaluated at MJAPI startup against {@link RLSEnforcementHealthReport}.
 */
export interface RLSStartupPolicyCheckConfig {
  readonly Mode: RLSEnforcementMode;
  readonly EnableRLSSessionStamping: boolean;
  readonly StrictStartupCheck: boolean;
  readonly BypassRoleName: string;
}

/**
 * Evaluates live database RLS health on MJAPI startup and enforces fail-closed invariants:
 *
 * 1. **Policies present while stamping is off (ALWAYS FATAL regardless of `strictStartupCheck`):**
 *    Refuses startup whenever live MJ RLS policies exist (`ActivePolicyCount > 0` or
 *    `UnexpectedPolicyTables.length > 0`) while `mode === 'off'` or `EnableRLSSessionStamping === false`,
 *    because ordinary MJAPI reads would silently return 0 rows across all protected tables.
 * 2. **Elevated DDL / database ownership on the MJAPI login (`db_owner`, `dbo`, `sysadmin`, `SUPERUSER`):**
 *    When RLS is active (`Mode !== 'off'` or `EnableRLSSessionStamping === true`), refuses startup when
 *    `StrictStartupCheck === true` (default) and logs a loud error warning when `StrictStartupCheck === false`
 *    (explicit dev opt-out).
 * 3. **General RLS misconfiguration under strict startup:**
 *    Refuses startup when `report.Status === 'misconfigured' && config.StrictStartupCheck`.
 */
export function AssertRLSEnforcementStartupHealth(
  report: RLSEnforcementHealthReport,
  config: RLSStartupPolicyCheckConfig,
  logError: (message: string) => void = LogError
): void {
  const stampingOff = config.Mode === 'off' || !config.EnableRLSSessionStamping;
  const activeCount = Math.max(report.ActivePolicyCount, report.UnexpectedPolicyTables.length);
  if (stampingOff && activeCount > 0) {
    const tableDetail =
      report.UnexpectedPolicyTables.length > 0 ? ` (${report.UnexpectedPolicyTables.join(', ')})` : '';
    throw new Error(
      `MJAPI startup refused (FATAL regardless of strictStartupCheck): database currently has ` +
        `${activeCount} active MJ RLS polic(ies)${tableDetail} while rlsEnforcement.mode='${config.Mode}' ` +
        `has session identity stamping disabled. Ordinary MJAPI queries would silently return 0 rows. ` +
        `Fix: run \`mj rls reconcile --mode off\` (with a '${config.BypassRoleName}' login) to drop database RLS policies, ` +
        `OR enable \`rlsEnforcement: { mode: 'sensitive' }\` in mj.config.cjs and restart MJAPI.`
    );
  }

  const rlsActive = config.EnableRLSSessionStamping || config.Mode !== 'off';
  if (rlsActive && report.HasElevatedDDLPrivilege) {
    const reason = report.ElevatedDDLPrivilegeReason ?? 'elevated database ownership / DDL privilege (db_owner / sysadmin / SUPERUSER)';
    const msg =
      `MJAPI database login '${report.LoginName}' holds ${reason} while Native RLS is active ` +
      `(rlsEnforcement.mode='${config.Mode}'). On SQL Server / PostgreSQL this implicitly bypasses ` +
      `or can disable security policies. Configure MJAPI to connect with a dedicated non-exempt, ` +
      `non-owner service login (never db_owner, sysadmin, or SUPERUSER), or set ` +
      `\`rlsEnforcement.strictStartupCheck: false\` explicitly in dev-only environments.`;
    if (config.StrictStartupCheck) {
      throw new Error(`MJAPI startup refused: ${msg}`);
    }
    logError(`[RLS Startup Check CRITICAL WARNING] ${msg}`);
  }

  if (report.Status === 'misconfigured' && config.StrictStartupCheck) {
    throw new Error(
      `MJAPI startup refused due to RLS enforcement misconfiguration: ${report.Errors.join(' | ')}` +
        (report.FixHint ? ` Fix: ${report.FixHint}` : '')
    );
  }
}
