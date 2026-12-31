import { afterEach, describe, expect, it, vi } from 'vitest';
import type sql from 'mssql';
import { Metadata, SetProvider } from '@memberjunction/core';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { SQLServerDataProvider } from '../SQLServerDataProvider';
import { SQLServerProviderConfigData } from '../types';

function makeStubPool(): sql.ConnectionPool {
  return {
    connected: true,
    config: { server: 'localhost', database: 'test_rls_inherit' },
  } as unknown as sql.ConnectionPool;
}

describe('SQLServerDataProvider.Config RLS session-stamping inheritance', () => {
  const originalProvider = Metadata.Provider; // global-provider-ok: unit test saves and restores global provider

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalProvider) {
      SetProvider(originalProvider);
    } else {
      Metadata.Provider = null as unknown as typeof Metadata.Provider; // global-provider-ok: unit test restores unset global provider
    }
  });

  it('inherits RLS session-stamping configuration from providerToUse when configData omits RLSEnforcementRolloutConfig', async () => {
    vi.spyOn(GenericDatabaseProvider.prototype, 'Config').mockResolvedValue(true);
    const parent = new SQLServerDataProvider();
    parent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive', AllowBootstrapEntities: true });

    const child = new SQLServerDataProvider();
    vi.spyOn(child as unknown as { loadViewColumnOrderCache: () => Promise<void> }, 'loadViewColumnOrderCache').mockResolvedValue();
    vi.spyOn(child as unknown as { loadMstvfCapabilityCache: () => Promise<void> }, 'loadMstvfCapabilityCache').mockResolvedValue();

    const ok = await child.Config(
      new SQLServerProviderConfigData(makeStubPool(), '__mj', 0, undefined, undefined, false),
      parent,
    );

    expect(ok).toBe(true);
    expect(child.EnableRLSSessionStamping).toBe(true);
    expect(child.RLSEnforcementRolloutConfig).toEqual({ Mode: 'sensitive', AllowBootstrapEntities: true });
  });

  it('inherits RLS session-stamping configuration from Metadata.Provider when both configData and providerToUse omit it', async () => {
    vi.spyOn(GenericDatabaseProvider.prototype, 'Config').mockResolvedValue(true);
    const globalProv = new SQLServerDataProvider();
    globalProv.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
    SetProvider(globalProv);

    const secondary = new SQLServerDataProvider();
    vi.spyOn(secondary as unknown as { loadViewColumnOrderCache: () => Promise<void> }, 'loadViewColumnOrderCache').mockResolvedValue();
    vi.spyOn(secondary as unknown as { loadMstvfCapabilityCache: () => Promise<void> }, 'loadMstvfCapabilityCache').mockResolvedValue();

    const ok = await secondary.Config(
      new SQLServerProviderConfigData(makeStubPool(), '__mj', 0, undefined, undefined, false),
    );

    expect(ok).toBe(true);
    expect(secondary.EnableRLSSessionStamping).toBe(true);
    expect(secondary.RLSEnforcementRolloutConfig).toEqual({ Mode: 'sensitive' });
  });

  it('honors explicit RLSEnforcementRolloutConfig ({ Mode: "off" }) over providerToUse and Metadata.Provider', async () => {
    vi.spyOn(GenericDatabaseProvider.prototype, 'Config').mockResolvedValue(true);
    const parent = new SQLServerDataProvider();
    parent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
    SetProvider(parent);

    const optOut = new SQLServerDataProvider();
    vi.spyOn(optOut as unknown as { loadViewColumnOrderCache: () => Promise<void> }, 'loadViewColumnOrderCache').mockResolvedValue();
    vi.spyOn(optOut as unknown as { loadMstvfCapabilityCache: () => Promise<void> }, 'loadMstvfCapabilityCache').mockResolvedValue();

    const cfg = new SQLServerProviderConfigData(makeStubPool(), '__mj', 0, undefined, undefined, false);
    cfg.RLSEnforcementRolloutConfig = { Mode: 'off' };
    const ok = await optOut.Config(cfg, parent);

    expect(ok).toBe(true);
    expect(optOut.EnableRLSSessionStamping).toBe(false);
    expect(optOut.RLSEnforcementRolloutConfig).toEqual({ Mode: 'off' });
  });
});

class ProbeProvider extends SQLServerDataProvider {
    public Bind(pool: object): void {
        this.BindVerificationPool(pool);
    }

    public RecordHealth(): void {
        this._lastRLSEnforcementHealthReport = {
            Status: 'healthy', Mode: 'sensitive', ActivePolicyCount: 1, MissingEntities: [],
            UnexpectedPolicyTables: [], DriftedEntities: [], LoginName: 'reader', LoginExempt: false,
            UnstampedProbeRan: true, UnstampedProbePassed: true, UnstampedProbeStatus: 'passed',
            Errors: [], Warnings: [],
        };
    }
}

it('shares verification only on the certified pool with matching rollout', () => {
    const parent = new ProbeProvider();
    const child = new ProbeProvider();
    const pool = {};
    parent.Bind(pool);
    parent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
    parent.RecordHealth();
    child.Bind({});
    child.CopyRLSSessionStampingConfigFrom(parent);
    expect(child.EnableRLSSessionStamping).toBe(true);
    expect(child.LastRLSEnforcementHealthReport).toBeNull();
    expect(child.ReusePoolVerificationFrom(parent)).toBe(false);
    child.Bind(pool);
    expect(child.ReusePoolVerificationFrom(parent)).toBe(true);
    expect(child.LastRLSEnforcementHealthReport).toBe(parent.LastRLSEnforcementHealthReport);
    child.Bind({});
    expect(child.LastRLSEnforcementHealthReport).toBeNull();
    child.Bind(pool);
    child.ConfigureRLSEnforcementRollout({ Mode: 'off' });
    expect(child.ReusePoolVerificationFrom(parent)).toBe(false);
});
