import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ApplicationInfo, EntityInfo } from '@memberjunction/core';
import { BuildAppEntityGroupsFromApplications } from './data-explorer-home.helper';
import { ExplorerStateService } from './services/explorer-state.service';

describe('DataExplorer home helpers & state group expansion', () => {
  describe('BuildAppEntityGroupsFromApplications', () => {
    it('matches expandedAppGroups case-insensitively for UUIDs and preserves __system_other__ sentinel', () => {
      const entityCrm = {
        ID: 'E1000000-0000-4000-8000-000000000001',
        Name: 'Accounts',
      } as unknown as EntityInfo;
      const entityAdmin = {
        ID: 'E1000000-0000-4000-8000-000000000002',
        Name: 'Users',
      } as unknown as EntityInfo;
      const entityUngrouped = {
        ID: 'E1000000-0000-4000-8000-000000000003',
        Name: 'Audit Logs',
      } as unknown as EntityInfo;

      const crmApp = {
        ID: 'A1B2C3D4-E5F6-7890-ABCD-EF1234567890',
        Name: 'CRM',
        Icon: 'fa-solid fa-briefcase',
        Color: null,
        ApplicationEntities: [{ EntityID: entityCrm.ID }],
      } as unknown as ApplicationInfo;

      const adminApp = {
        ID: 'B2C3D4E5-F6A7-8901-BCDE-F12345678901',
        Name: 'Admin',
        Icon: 'fa-solid fa-shield',
        Color: null,
        ApplicationEntities: [{ EntityID: entityAdmin.ID }],
      } as unknown as ApplicationInfo;

      const groups = BuildAppEntityGroupsFromApplications(
        [crmApp, adminApp],
        [entityCrm, entityAdmin, entityUngrouped],
        [
          // Persisted lowercase UUID must match uppercase SQL Server ApplicationInfo.ID
          'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
          '__system_other__',
        ]
      );

      const crm = groups.find((g) => g.applicationName === 'CRM');
      const admin = groups.find((g) => g.applicationName === 'Admin');
      const other = groups.find((g) => g.applicationId === '__system_other__');

      expect(crm?.isExpanded).toBe(true);
      expect(admin?.isExpanded).toBe(false);
      expect(other?.isExpanded).toBe(true);
    });
  });

  describe('ExplorerStateService.ToggleAppGroupExpanded', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.clearAllTimers();
      vi.useRealTimers();
    });

    it('collapses a persisted UUID regardless of casing and toggles __system_other__ cleanly', () => {
      const service = new ExplorerStateService();
      const upperId = 'A1B2C3D4-E5F6-7890-ABCD-EF1234567890';
      const lowerId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

      // Expand with uppercase UUID, then toggle with lowercase UUID -> must remove (collapse)
      service.ToggleAppGroupExpanded(upperId);
      expect(service.CurrentState.expandedAppGroups).toEqual([upperId]);

      service.ToggleAppGroupExpanded(lowerId);
      expect(service.CurrentState.expandedAppGroups).toEqual([]);

      // Toggle non-UUID sentinel '__system_other__' expand -> collapse
      service.ToggleAppGroupExpanded('__system_other__');
      expect(service.CurrentState.expandedAppGroups).toEqual(['__system_other__']);

      service.ToggleAppGroupExpanded('__system_other__');
      expect(service.CurrentState.expandedAppGroups).toEqual([]);
    });
  });
});
