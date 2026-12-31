import { AssertRLSEnforcementStartupHealth, type GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import type { ConfigInfo } from '../config.js';

/** Credentials have no effect until the runtime schema manager is explicitly enabled. */
export function ResolveSchemaPoolCredentials(enabled: boolean, env: NodeJS.ProcessEnv = process.env) {
  if (!enabled || !env.CODEGEN_DB_USERNAME?.trim() || !env.CODEGEN_DB_PASSWORD) return undefined;
  return { User: env.CODEGEN_DB_USERNAME, Password: env.CODEGEN_DB_PASSWORD };
}

export interface PoolVerificationContext {
  readonly Provider: GenericDatabaseProvider;
  readonly Pool: object;
  readonly Purpose: 'ReadWrite' | 'ReadOnly' | 'AdhocReadOnly';
}

interface Evidence {
  readonly provider: GenericDatabaseProvider;
  readonly purpose: PoolVerificationContext['Purpose'];
  readonly signature: string;
}

/** Only providers dedicated to startup probes are retained. Request providers consume their evidence. */
export class PoolVerificationService {
  private readonly evidence = new WeakMap<object, Evidence>();

  private signature(provider: GenericDatabaseProvider): string {
    return JSON.stringify([provider.EnableRLSSessionStamping, provider.RLSEnforcementRolloutConfig]);
  }

  public async Verify(context: PoolVerificationContext, settings?: ConfigInfo['rlsEnforcement']): Promise<void> {
    const { Pool: pool, Provider: provider, Purpose: purpose } = context;
    this.evidence.delete(pool);
    if (!provider.UsesVerificationPool(pool)) throw new Error('Provider does not own the specified pool.');
    const signature = this.signature(provider);
    const bypassRoleName = settings?.bypassRoleName ?? 'mj_rls_bypass';
    const report = await provider.VerifyRLSEnforcementRuntimeHealth(bypassRoleName);
    AssertRLSEnforcementStartupHealth(report, {
      Mode: provider.RLSEnforcementRolloutConfig.Mode,
      EnableRLSSessionStamping: provider.EnableRLSSessionStamping,
      StrictStartupCheck: settings?.strictStartupCheck,
      BypassRoleName: bypassRoleName,
    });
    if (!provider.UsesVerificationPool(pool) || signature !== this.signature(provider)) {
      throw new Error('Pool changed during verification.');
    }
    this.evidence.set(pool, { provider, purpose, signature });
  }

  public IsVerified(pool: object): boolean {
    const entry = this.evidence.get(pool);
    return !!entry && entry.provider.UsesVerificationPool(pool) &&
      entry.signature === this.signature(entry.provider) &&
      entry.provider.LastRLSEnforcementHealthReport?.Status === 'healthy';
  }

  /** Lenient deployments can propagate their own degraded report, never another login's healthy report. */
  public Apply(context: PoolVerificationContext): void {
    const entry = this.evidence.get(context.Pool);
    if (!entry || entry.purpose !== context.Purpose || !context.Provider.UsesVerificationPool(context.Pool) ||
        entry.signature !== this.signature(context.Provider) || !context.Provider.ReusePoolVerificationFrom(entry.provider)) {
      throw new Error('Database pool requires independent verification.');
    }
  }
}

export const ServerPoolVerification = new PoolVerificationService();
