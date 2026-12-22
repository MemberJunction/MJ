import { describe, it, expect, vi } from 'vitest';
import { ConnectionsComponent } from './connections.component';
import { EntityMapRow, IntegrationSummary } from '../../services/integration-data.service';

function makeConnectionsHarness(): ConnectionsComponent {
  const c = Object.create(ConnectionsComponent.prototype) as ConnectionsComponent;
  const internals = c as unknown as Record<string, unknown>;
  internals['cdr'] = { detectChanges: vi.fn(), markForCheck: vi.fn() };
  internals['dataService'] = {
    ToggleEntityMapEnabled: vi.fn().mockResolvedValue(false),
    UpdateSyncDirection: vi.fn().mockResolvedValue(false)
  };
  return c;
}

describe('ConnectionsComponent — status badges, credential hints, and failed save rollback', () => {
  it('reports missing credential when CredentialID is null instead of hardcoding API Key configured', () => {
    const c = makeConnectionsHarness();
    const summary = {
      Integration: { ID: 'ci-1', Name: 'Adaptive', CredentialID: null, DriverClassName: 'AdaptiveConnector', IsActive: true },
      SourceType: null,
      Icon: null,
      LatestRun: null,
      RecentRuns: [],
      StatusColor: 'gray',
      RelativeTime: 'Never',
      TotalRecordsSyncedToday: 0,
      TotalErrors: 0,
      DurationMs: null
    } as unknown as IntegrationSummary;

    expect(c.GetCredentialHint(summary)).toBe('No credential');
  });

  it('reports Queued status badge instead of falling through to Inactive', () => {
    const c = makeConnectionsHarness();
    const summary = {
      Integration: { ID: 'ci-1', Name: 'Elevate', IsActive: true },
      SourceType: null,
      Icon: null,
      LatestRun: { ID: 'r1', Status: 'Queued' },
      RecentRuns: [],
      StatusColor: 'amber',
      RelativeTime: '1m ago',
      TotalRecordsSyncedToday: 0,
      TotalErrors: 0,
      DurationMs: null
    } as unknown as IntegrationSummary;

    expect(c.GetStatusBadge(summary)).toBe('Queued');
  });

  it('reverts SyncEnabled when ToggleEntityMapEnabled returns false', async () => {
    const c = makeConnectionsHarness();
    const map: EntityMapRow = {
      ID: 'em-1',
      CompanyIntegrationID: 'ci-1',
      ExternalObjectName: 'Account',
      ExternalObjectLabel: 'Account',
      EntityID: 'e-1',
      SyncDirection: 'Pull',
      SyncEnabled: true,
      MatchStrategy: null,
      ConflictResolution: 'SourceWins',
      Priority: 1,
      DeleteBehavior: 'SoftDelete',
      Status: 'Active',
      Entity: 'Accounts'
    };
    const checkbox = { checked: false } as HTMLInputElement;

    await c.OnToggleMapEnabled(map, { target: checkbox } as unknown as Event);

    expect(map.SyncEnabled).toBe(true);
    expect(checkbox.checked).toBe(true);
  });

  it('reverts SyncDirection when UpdateSyncDirection returns false', async () => {
    const c = makeConnectionsHarness();
    const map: EntityMapRow = {
      ID: 'em-1',
      CompanyIntegrationID: 'ci-1',
      ExternalObjectName: 'Account',
      ExternalObjectLabel: 'Account',
      EntityID: 'e-1',
      SyncDirection: 'Pull',
      SyncEnabled: true,
      MatchStrategy: null,
      ConflictResolution: 'SourceWins',
      Priority: 1,
      DeleteBehavior: 'SoftDelete',
      Status: 'Active',
      Entity: 'Accounts'
    };

    await c.CycleSyncDirection(map);

    expect(map.SyncDirection).toBe('Pull');
  });
});
