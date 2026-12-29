import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, EntityPermissionInfo, UserInfo, type RLSEnforcementRolloutConfig } from '@memberjunction/core';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
import type { RLSEnforcementHealthReport } from '@memberjunction/generic-database-provider';
import { MJGlobal } from '@memberjunction/global';
import { RecordAccessEngine, type RecordAccessDriftReport } from '../custom/RecordAccessEngine';
import {
    CanBypassLegacyAppReadHooksForEntity,
    type RLSNativeBypassCapableProvider,
} from '../custom/RecordAccessNativeRlsGate';

const ENTITY_ID_CONVERSATIONS = '13248F34-2837-EF11-86D4-6045BDEE16E6';
const ENTITY_ID_ARTIFACTS = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD';
const ENTITY_ID_NOTETAKER_SESSIONS = '99999999-AAAA-4AAA-8AAA-111111111101';
const ENTITY_ID_DEALS = '99999999-BBBB-4BBB-8BBB-222222222202';
const ROLE_UI_ID = 'AAAAAAAA-1111-4111-8111-111111111111';
const ROLE_CUSTOM_ID = 'AAAAAAAA-2222-4222-8222-222222222222';
const ROLE_DEV_ID = 'AAAAAAAA-3333-4333-8333-333333333333';
const FILTER_UI_CONV_ID = '3B30EC22-0E54-45F1-9F3A-A6B7100662A4';
const FILTER_CUSTOM_NARROW_ID = 'BBBBBBBB-1111-4111-8111-111111111111';
const USER_1_ID = 'CCCCCCCC-1111-4111-8111-111111111111';

function buildHealthyReport(overrides?: Partial<RLSEnforcementHealthReport>): RLSEnforcementHealthReport {
    return {
        Status: 'healthy',
        Mode: 'sensitive',
        ActivePolicyCount: 10,
        MissingEntities: [],
        UnexpectedPolicyTables: [],
        DriftedEntities: [],
        LoginName: 'mj_app_svc',
        LoginExempt: false,
        UnstampedProbeRan: true,
        UnstampedProbePassed: true,
        UnstampedProbeStatus: 'passed',
        Errors: [],
        Warnings: [],
        ...overrides,
    };
}

function buildProvider(options?: {
    providerType?: 'Database' | 'Network';
    stamping?: boolean;
    rollout?: RLSEnforcementRolloutConfig;
    report?: RLSEnforcementHealthReport | null;
    needingReconcile?: string[];
    entities?: EntityInfo[];
}): RLSNativeBypassCapableProvider {
    const entities = options?.entities ?? [];
    return {
        ProviderType: options?.providerType ?? 'Database',
        Entities: entities,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        EntityByID: (id: string) => entities.find((e) => e.ID.toLowerCase() === id.trim().toLowerCase()),
        EnableRLSSessionStamping: options?.stamping ?? true,
        RLSEnforcementRolloutConfig: options?.rollout ?? { Mode: 'sensitive' },
        LastRLSEnforcementHealthReport: options?.report === undefined ? buildHealthyReport() : options.report,
        GetRLSEntitiesNeedingReconciliation: () => options?.needingReconcile ?? [],
    } as unknown as RLSNativeBypassCapableProvider;
}

function buildEntity(init: {
    id: string;
    name: string;
    recordAccessModel?: EntityInfo['RecordAccessModel'];
    permissions: Array<{
        roleId: string;
        type?: 'Allow' | 'Deny';
        canRead?: boolean;
        readFilterId?: string | null;
    }>;
}): EntityInfo {
    const entity = new EntityInfo({
        ID: init.id,
        Name: init.name,
        SchemaName: '__mj',
        BaseTable: init.name.replace(/[^A-Za-z0-9]/g, ''),
        BaseView: `vw${init.name.replace(/[^A-Za-z0-9]/g, '')}`,
        RecordAccessModel: init.recordAccessModel ?? 'RecordGrant',
    });
    const perms = init.permissions.map(
        (p, idx) =>
            new EntityPermissionInfo({
                ID: `EEEEEEEE-0000-4000-8000-00000000000${idx + 1}`,
                EntityID: init.id,
                RoleID: p.roleId,
                Type: p.type ?? 'Allow',
                CanRead: p.canRead ?? true,
                ReadRLSFilterID: p.readFilterId ?? null,
            })
    );
    Object.defineProperty(entity, 'Permissions', { value: perms, configurable: true });
    return entity;
}

function buildUser(roleIds: string[], overrides?: Partial<UserInfo>): UserInfo {
    return new UserInfo(null, {
        ID: USER_1_ID,
        Name: 'User One',
        Email: 'user1@example.com',
        IsActive: true,
        UserRoles: roleIds.map((r) => ({ UserID: USER_1_ID, RoleID: r })),
        ...overrides,
    });
}

describe('RecordAccessNativeRlsGate', () => {
    beforeEach(() => {
        RecordAccessEngine.Instance.ResetForTesting();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        RecordAccessEngine.Instance.ResetForTesting();
    });

    it('returns true only when stamping, rollout, healthy unstamped probe, RecordGrant model, and role filter allow-list all positively hold', () => {
        const conv = buildEntity({
            id: ENTITY_ID_CONVERSATIONS,
            name: 'MJ: Conversations',
            recordAccessModel: 'RecordGrant',
            permissions: [{ roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID }],
        });
        const provider = buildProvider({ entities: [conv] });
        const user = buildUser([ROLE_UI_ID]);

        const ok = CanBypassLegacyAppReadHooksForEntity({
            Provider: provider,
            EntityInfo: conv,
            User: user,
            AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
        });
        expect(ok).toBe(true);
    });

    it('fails closed when health report is missing, degraded, inconclusive, loginExempt, or marks entity missing/drifted/needing reconciliation', () => {
        const conv = buildEntity({
            id: ENTITY_ID_CONVERSATIONS,
            name: 'MJ: Conversations',
            recordAccessModel: 'RecordGrant',
            permissions: [{ roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID }],
        });
        const user = buildUser([ROLE_UI_ID]);

        const badReports: Array<RLSEnforcementHealthReport | null> = [
            null,
            buildHealthyReport({ Status: 'degraded', UnstampedProbeStatus: 'inconclusive', UnstampedProbePassed: false }),
            buildHealthyReport({ Status: 'misconfigured', LoginExempt: true }),
            buildHealthyReport({ UnstampedProbeRan: false, UnstampedProbePassed: false, UnstampedProbeStatus: 'skipped' }),
            buildHealthyReport({ MissingEntities: ['MJ: Conversations'] }),
            buildHealthyReport({ DriftedEntities: ['MJ: Conversations'] }),
        ];

        for (const report of badReports) {
            expect(
                CanBypassLegacyAppReadHooksForEntity({
                    Provider: buildProvider({ entities: [conv], report }),
                    EntityInfo: conv,
                    User: user,
                    AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
                })
            ).toBe(false);
        }

        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: buildProvider({ entities: [conv], needingReconcile: ['MJ: Conversations'] }),
                EntityInfo: conv,
                User: user,
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
            })
        ).toBe(false);

        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: buildProvider({ entities: [conv], stamping: false }),
                EntityInfo: conv,
                User: user,
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
            })
        ).toBe(false);

        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: buildProvider({ entities: [conv], rollout: { Mode: 'off' } }),
                EntityInfo: conv,
                User: user,
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
            })
        ).toBe(false);

        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: buildProvider({ entities: [conv], providerType: 'Network' }),
                EntityInfo: conv,
                User: user,
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
            })
        ).toBe(false);
    });

    it('fails closed when entity RecordAccessModel is not RecordGrant or when user holds any unfiltered/custom/deny role', () => {
        const legacyConv = buildEntity({
            id: ENTITY_ID_CONVERSATIONS,
            name: 'MJ: Conversations',
            recordAccessModel: 'LegacyRowFilter',
            permissions: [{ roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID }],
        });
        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: buildProvider({ entities: [legacyConv] }),
                EntityInfo: legacyConv,
                User: buildUser([ROLE_UI_ID]),
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
            })
        ).toBe(false);

        // User holds BOTH UI (filtered) AND Developer/Custom unfiltered CanRead=true -> MUST NOT bypass!
        const mixedPermsEntity = buildEntity({
            id: ENTITY_ID_ARTIFACTS,
            name: 'MJ: Artifacts',
            recordAccessModel: 'RecordGrant',
            permissions: [
                { roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID },
                { roleId: ROLE_DEV_ID, canRead: true, readFilterId: null },
            ],
        });
        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: buildProvider({ entities: [mixedPermsEntity] }),
                EntityInfo: mixedPermsEntity,
                User: buildUser([ROLE_UI_ID, ROLE_DEV_ID]),
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
            })
        ).toBe(false);

        // User holds custom narrower ReadRLSFilterID NOT in AllowedReadFilterIDs -> MUST NOT bypass!
        const customFilterEntity = buildEntity({
            id: ENTITY_ID_CONVERSATIONS,
            name: 'MJ: Conversations',
            recordAccessModel: 'RecordGrant',
            permissions: [
                { roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID },
                { roleId: ROLE_CUSTOM_ID, canRead: true, readFilterId: FILTER_CUSTOM_NARROW_ID },
            ],
        });
        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: buildProvider({ entities: [customFilterEntity] }),
                EntityInfo: customFilterEntity,
                User: buildUser([ROLE_CUSTOM_ID]),
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
            })
        ).toBe(false);

        // User holds a Deny permission for Read -> MUST NOT bypass!
        const denyEntity = buildEntity({
            id: ENTITY_ID_CONVERSATIONS,
            name: 'MJ: Conversations',
            recordAccessModel: 'RecordGrant',
            permissions: [
                { roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID },
                { roleId: ROLE_CUSTOM_ID, type: 'Deny', canRead: true, readFilterId: null },
            ],
        });
        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: buildProvider({ entities: [denyEntity] }),
                EntityInfo: denyEntity,
                User: buildUser([ROLE_UI_ID, ROLE_CUSTOM_ID]),
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
            })
        ).toBe(false);
    });

    it('fails closed when RecordAccessEngine.LastDriftReport reports unhealthy drift', () => {
        const conv = buildEntity({
            id: ENTITY_ID_CONVERSATIONS,
            name: 'MJ: Conversations',
            recordAccessModel: 'RecordGrant',
            permissions: [{ roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID }],
        });
        const provider = buildProvider({ entities: [conv] });
        const user = buildUser([ROLE_UI_ID]);

        const unhealthyDrift: RecordAccessDriftReport = {
            Healthy: false,
            CheckedAt: new Date(),
            EntityFilter: null,
            Sources: [],
            TotalMissing: 1,
            TotalOrphaned: 0,
            TotalStale: 0,
            Errors: [],
        };
        vi.spyOn(RecordAccessEngine.Instance, 'LastDriftReport', 'get').mockReturnValue(unhealthyDrift);

        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: provider,
                EntityInfo: conv,
                User: user,
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
            })
        ).toBe(false);
    });

    it('validates registered artifact permission delegates against RecordGrant & AllowedArtifactDelegateKeys', () => {
        const artifactEnt = buildEntity({
            id: ENTITY_ID_ARTIFACTS,
            name: 'MJ: Artifacts',
            recordAccessModel: 'RecordGrant',
            permissions: [{ roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID }],
        });
        const migratedSessionEnt = buildEntity({
            id: ENTITY_ID_NOTETAKER_SESSIONS,
            name: 'MJ: Notetaker Sessions',
            recordAccessModel: 'RecordGrant',
            permissions: [],
        });
        const unmigratedDealEnt = buildEntity({
            id: ENTITY_ID_DEALS,
            name: 'Test Unmigrated Deals',
            recordAccessModel: 'Catalog',
            permissions: [],
        });
        const provider = buildProvider({
            rollout: { Mode: 'all' },
            entities: [artifactEnt, migratedSessionEnt, unmigratedDealEnt],
        });
        const user = buildUser([ROLE_UI_ID]);

        // Case 1: Only migrated Notetaker Sessions delegate registered -> allows bypass
        const getKeysSpy = vi
            .spyOn(ArtifactPermissionEngine.Instance, 'GetRegisteredDelegateEntityKeys')
            .mockReturnValue(['mj: notetaker sessions']);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistrationsByRootClass').mockReturnValue([]);

        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: provider,
                EntityInfo: artifactEnt,
                User: user,
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
                CheckArtifactDelegates: true,
                AllowedArtifactDelegateKeys: ['MJ: Notetaker Sessions'],
            })
        ).toBe(true);

        // Case 2: Unmigrated Deals delegate present -> fails closed!
        getKeysSpy.mockReturnValue(['mj: notetaker sessions', 'test unmigrated deals']);
        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: provider,
                EntityInfo: artifactEnt,
                User: user,
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
                CheckArtifactDelegates: true,
                AllowedArtifactDelegateKeys: ['MJ: Notetaker Sessions'],
            })
        ).toBe(false);
    });

    it('fails closed for magic-link anonymous or widget guest callers', () => {
        const conv = buildEntity({
            id: ENTITY_ID_CONVERSATIONS,
            name: 'MJ: Conversations',
            recordAccessModel: 'RecordGrant',
            permissions: [{ roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID }],
        });
        const guest = buildUser([ROLE_UI_ID]);
        guest.IsMagicLinkAnonymous = true;

        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: buildProvider({ entities: [conv] }),
                EntityInfo: conv,
                User: guest,
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
            })
        ).toBe(false);
    });

    it('fails closed when RequiredRecordGrantEntityNames contains an entity not yet flipped to RecordGrant', () => {
        const versionEnt = buildEntity({
            id: 'EEEEEEEE-1111-4111-8111-111111111111',
            name: 'MJ: Artifact Versions',
            recordAccessModel: 'Catalog',
            permissions: [{ roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID }],
        });
        const artifactCatalogEnt = buildEntity({
            id: ENTITY_ID_ARTIFACTS,
            name: 'MJ: Artifacts',
            recordAccessModel: 'Catalog',
            permissions: [{ roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID }],
        });
        const artifactGrantEnt = buildEntity({
            id: ENTITY_ID_ARTIFACTS,
            name: 'MJ: Artifacts',
            recordAccessModel: 'RecordGrant',
            permissions: [{ roleId: ROLE_UI_ID, canRead: true, readFilterId: FILTER_UI_CONV_ID }],
        });
        const user = buildUser([ROLE_UI_ID]);

        // Unflipped parent MJ: Artifacts must block bypass even when RequireRecordGrantModel is false
        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: buildProvider({ rollout: { Mode: 'all' }, entities: [versionEnt, artifactCatalogEnt] }),
                EntityInfo: versionEnt,
                User: user,
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
                RequireRecordGrantModel: false,
                RequiredRecordGrantEntityNames: ['MJ: Artifacts'],
            })
        ).toBe(false);

        // Once parent MJ: Artifacts has flipped to RecordGrant, child entity may bypass
        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: buildProvider({ rollout: { Mode: 'all' }, entities: [versionEnt, artifactGrantEnt] }),
                EntityInfo: versionEnt,
                User: user,
                AllowedReadFilterIDs: [FILTER_UI_CONV_ID],
                RequireRecordGrantModel: false,
                RequiredRecordGrantEntityNames: ['MJ: Artifacts'],
            })
        ).toBe(true);
    });

    it('enforces sensitive rollout bypass gate on MJ: Artifacts (and fails closed when non-Notetaker delegate is registered)', () => {
        const artifactEnt = buildEntity({
            id: ENTITY_ID_ARTIFACTS,
            name: 'MJ: Artifacts',
            recordAccessModel: 'RecordGrant',
            permissions: [{ roleId: ROLE_UI_ID, canRead: true, readFilterId: '4A10F2E1-6C11-4A10-9F11-111111110001' }],
        });
        const notetakerEnt = buildEntity({
            id: ENTITY_ID_NOTETAKER_SESSIONS,
            name: 'MJ: Notetaker Sessions',
            recordAccessModel: 'RecordGrant',
            permissions: [],
        });
        const customDelegateEnt = buildEntity({
            id: ENTITY_ID_DEALS,
            name: 'MJ_BizApps_Sales: Deals',
            recordAccessModel: 'RecordGrant',
            permissions: [],
        });
        const provider = buildProvider({
            rollout: { Mode: 'sensitive' },
            entities: [artifactEnt, notetakerEnt, customDelegateEnt],
        });
        const user = buildUser([ROLE_UI_ID]);

        const keysSpy = vi
            .spyOn(ArtifactPermissionEngine.Instance, 'GetRegisteredDelegateEntityKeys')
            .mockReturnValue(['mj: notetaker sessions']);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistrationsByRootClass').mockReturnValue([]);

        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: provider,
                EntityInfo: artifactEnt,
                User: user,
                AllowedReadFilterIDs: ['4A10F2E1-6C11-4A10-9F11-111111110001'],
                CheckArtifactDelegates: true,
                AllowedArtifactDelegateKeys: ['MJ: Notetaker Sessions'],
            })
        ).toBe(true);

        // Even when Deals is RecordGrant, if Deals is not in AllowedArtifactDelegateKeys under sensitive mode, fail closed!
        keysSpy.mockReturnValue(['mj: notetaker sessions', 'mj_bizapps_sales: deals']);
        expect(
            CanBypassLegacyAppReadHooksForEntity({
                Provider: provider,
                EntityInfo: artifactEnt,
                User: user,
                AllowedReadFilterIDs: ['4A10F2E1-6C11-4A10-9F11-111111110001'],
                CheckArtifactDelegates: true,
                AllowedArtifactDelegateKeys: ['MJ: Notetaker Sessions'],
            })
        ).toBe(false);
    });
});
