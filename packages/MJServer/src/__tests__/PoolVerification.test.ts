import { describe, expect, it, vi } from 'vitest';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { PoolVerificationService } from '../services/PoolVerification.js';

class TestProvider extends SQLServerDataProvider {
  public constructor(pool: object) {
    super();
    this.BindVerificationPool(pool);
    this.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
  }

  public override async VerifyRLSEnforcementRuntimeHealth() {
    const report = {
      Status: 'healthy', Mode: 'sensitive', ActivePolicyCount: 1, MissingEntities: [],
      UnexpectedPolicyTables: [], DriftedEntities: [], LoginName: 'reader', LoginExempt: false,
      UnstampedProbeRan: true, UnstampedProbePassed: true, UnstampedProbeStatus: 'passed',
      Errors: [], Warnings: [],
    } as const;
    this._lastRLSEnforcementHealthReport = report;
    return report;
  }
}

describe('pool certification', () => {
  it('probes separate logins and replicas and restricts reuse to the same purpose', async () => {
    const verifier = new PoolVerificationService();
    for (const Purpose of ['ReadWrite', 'ReadOnly', 'AdhocReadOnly'] as const) {
      const Pool = {};
      const Provider = new TestProvider(Pool);
      const probe = vi.spyOn(Provider, 'VerifyRLSEnforcementRuntimeHealth');
      expect(verifier.IsVerified(Pool)).toBe(false);
      await verifier.Verify({ Provider, Pool, Purpose });
      expect(probe).toHaveBeenCalledOnce();
      expect(verifier.IsVerified(Pool)).toBe(true);
      const request = new TestProvider(Pool);
      verifier.Apply({ Provider: request, Pool, Purpose });
      expect(request.LastRLSEnforcementHealthReport).toBe(Provider.LastRLSEnforcementHealthReport);
      expect(() => verifier.Apply({ Provider: new TestProvider({}), Pool, Purpose })).toThrow();
      expect(() => verifier.Apply({ Provider: request, Pool, Purpose: Purpose === 'ReadOnly' ? 'ReadWrite' : 'ReadOnly' })).toThrow();
      Provider.ConfigureRLSEnforcementRollout({ Mode: 'off' });
      expect(verifier.IsVerified(Pool)).toBe(false);
      expect(() => verifier.Apply({ Provider: request, Pool, Purpose })).toThrow();
    }
  });

  it('discards previous certification on failed recheck', async () => {
    const verifier = new PoolVerificationService();
    const pool = {};
    const provider = new TestProvider(pool);
    const context = { Provider: provider, Pool: pool, Purpose: 'ReadOnly' } as const;
    await verifier.Verify(context);
    vi.spyOn(provider, 'VerifyRLSEnforcementRuntimeHealth').mockRejectedValue(new Error('offline'));
    await expect(verifier.Verify(context)).rejects.toThrow('offline');
    expect(verifier.IsVerified(pool)).toBe(false);
    expect(() => verifier.Apply(context)).toThrow();
  });
});
