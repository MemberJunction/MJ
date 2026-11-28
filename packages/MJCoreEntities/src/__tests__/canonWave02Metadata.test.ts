/**
 * Deterministic unit tests verifying Wave 0.2 Canon metadata contracts:
 * - D3: Graph Permissions domain registration & GraphPermissionProvider parity
 * - D4: UI role default Read on MJ Canon + UI: Accessible Graphs RLS + UI read on 5 type tables
 * - D30: Knowledge Hub Canon autonomy settings initialized to Review & 'What ships switched off' OFF
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { GranteeType, PermissionAction } from '@memberjunction/core';
import {
    MJAIAgentLearningCycleProposalSchema,
    MJGraphPermissionSchema,
} from '../generated/schemas/__mj.js';
import { GraphPermissionProvider } from '../custom/PermissionProviders/GraphPermissionProvider.js';
import { PERMISSION_DOMAIN_ICONS } from '../engines/PermissionEngine.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../');

interface PermissionDomainSeed {
    fields: {
        Name: string;
        Description: string;
        ProviderClassName: string;
        SupportedGranteeTypes: string;
        SupportedActions: string;
        SupportsDeny: boolean;
        SupportsExpiration: boolean;
        SupportsHierarchyInheritance: boolean;
        IsActive: boolean;
        DisplayOrder: number;
        Icon: string;
    };
    primaryKey: { ID: string };
}

interface GraphPermissionSeed {
    fields: {
        GraphID: string;
        UserID: string | null;
        RoleID: string | null;
        PermissionLevel: string;
    };
    primaryKey: { ID: string };
}

interface RLSFilterSeed {
    fields: {
        Name: string;
        Description: string;
        FilterText: string;
        PlatformVariants?: string;
    };
    primaryKey: { ID: string };
}

interface EntityPermissionSeed {
    fields: {
        EntityID: string;
        RoleID: string;
        Type: string;
        CanRead: boolean;
        CanCreate: boolean;
        CanUpdate: boolean;
        CanDelete: boolean;
        ReadRLSFilterID?: string;
    };
    primaryKey: { ID: string };
}

interface ApplicationSettingSeed {
    fields: {
        ApplicationID: string | null;
        Name: string;
        Value: string | Record<string, unknown>;
        Comments?: string;
    };
    primaryKey: { ID: string };
}

function readJson<T>(relativePath: string): T {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8')) as T;
}

describe('Wave 0.2 Canon Metadata Contracts', () => {
    describe('D3: Graph Permissions permission domain', () => {
        const domains = readJson<PermissionDomainSeed[]>('metadata/permission-domains/.permission-domains.json');
        const graphDomain = domains.find((d) => d.fields.Name === 'Graph Permissions');

        it('registers Graph Permissions in .permission-domains.json matching GraphPermissionProvider', () => {
            expect(graphDomain).toBeDefined();
            const provider = new GraphPermissionProvider();

            expect(graphDomain?.fields.ProviderClassName).toBe('MJGraphPermissionProvider');
            expect(graphDomain?.fields.IsActive).toBe(true);
            expect(graphDomain?.fields.SupportsDeny).toBe(provider.SupportsDeny);
            expect(graphDomain?.fields.SupportedGranteeTypes.split(',').sort()).toEqual(
                [...provider.SupportedGranteeTypes].sort(),
            );
            expect(graphDomain?.fields.SupportedActions.split(',').sort()).toEqual(
                [...provider.SupportedActions].sort(),
            );
            expect(PERMISSION_DOMAIN_ICONS['Graph Permissions']).toBe(graphDomain?.fields.Icon);
        });

        it('uses only valid normalized PermissionAction and GranteeType tokens', () => {
            const validActions: readonly PermissionAction[] = ['Read', 'Create', 'Update', 'Delete', 'Share', 'Execute', 'Admin'];
            const validGrantees: readonly GranteeType[] = ['User', 'Role', 'Everyone', 'Public'];
            for (const a of graphDomain!.fields.SupportedActions.split(',')) {
                expect(validActions).toContain(a);
            }
            for (const g of graphDomain!.fields.SupportedGranteeTypes.split(',')) {
                expect(validGrantees).toContain(g);
            }
        });
    });

    describe('D4: Default grants, RLS filter, and graph type table permissions', () => {
        const graphPerms = readJson<GraphPermissionSeed[]>('metadata/graph-permissions/.graph-permissions.json');
        const rlsFilters = readJson<RLSFilterSeed[]>('metadata/row-level-security-filters/.graph-rls-filters.json');
        const entityPerms = readJson<EntityPermissionSeed[]>('metadata/entity-permissions/.canon-graph-permissions.json');
        const syncConfig = readJson<{ directoryOrder: string[] }>('metadata/.mj-sync.json');

        it('seeds Read (and never Use/Approve) for the UI role on MJ Canon only', () => {
            expect(graphPerms).toHaveLength(1);
            const grant = graphPerms[0];
            expect(grant.fields.GraphID).toBe('@lookup:MJ: Graphs.Name=MJ Canon');
            expect(grant.fields.RoleID).toBe('@lookup:MJ: Roles.Name=UI');
            expect(grant.fields.UserID).toBeNull();
            expect(grant.fields.PermissionLevel).toBe('Read');
            expect(MJGraphPermissionSchema.shape.PermissionLevel.safeParse(grant.fields.PermissionLevel).success).toBe(true);
            expect(grant.primaryKey.ID).toMatch(/^[0-9A-F-]{36}$/);
        });

        it('defines UI: Accessible Graphs RLS filter with SQL Server & PostgreSQL PlatformVariants', () => {
            const filter = rlsFilters.find((f) => f.fields.Name === 'UI: Accessible Graphs');
            expect(filter).toBeDefined();
            expect(filter?.fields.FilterText).toContain('GraphPermission');
            expect(filter?.fields.FilterText).toContain("'Read', 'Use', 'Approve'");
            expect(filter?.fields.FilterText).not.toContain("'None'");

            const variants = JSON.parse(filter!.fields.PlatformVariants!) as {
                FilterText?: { postgresql?: string };
            };
            expect(variants.FilterText?.postgresql).toContain('"GraphPermission"');
            expect(variants.FilterText?.postgresql).toContain("'Read', 'Use', 'Approve'");
        });

        it('binds UI: Accessible Graphs RLS to MJ: Graphs and preserves UI Read on all 5 graph type tables', () => {
            const byEntity = new Map(entityPerms.map((p) => [p.fields.EntityID, p.fields]));

            const graphsPerm = byEntity.get('@lookup:MJ: Entities.Name=MJ: Graphs');
            expect(graphsPerm?.RoleID).toBe('@lookup:MJ: Roles.Name=UI');
            expect(graphsPerm?.CanRead).toBe(true);
            expect(graphsPerm?.CanCreate).toBe(false);
            expect(graphsPerm?.ReadRLSFilterID).toBe('@lookup:MJ: Row Level Security Filters.Name=UI: Accessible Graphs');

            for (const typeEntity of [
                'MJ: Graph Types',
                'MJ: Graph Concept Types',
                'MJ: Graph Authority Tiers',
                'MJ: Graph Edge Types',
                'MJ: Graph Edge Type Endpoints',
            ]) {
                const perm = byEntity.get(`@lookup:MJ: Entities.Name=${typeEntity}`);
                expect(perm, typeEntity).toBeDefined();
                expect(perm?.CanRead, typeEntity).toBe(true);
                expect(perm?.ReadRLSFilterID, typeEntity).toBeUndefined();
            }
        });

        it('orders graph-permissions after graphs and roles and application-settings after applications in .mj-sync.json', () => {
            const order = syncConfig.directoryOrder;
            expect(order.indexOf('graph-permissions')).toBeGreaterThan(order.indexOf('graphs'));
            expect(order.indexOf('graph-permissions')).toBeGreaterThan(order.indexOf('roles'));
            expect(order.indexOf('row-level-security-filters')).toBeGreaterThan(order.indexOf('graph-permissions'));
            expect(order.indexOf('entity-permissions')).toBeGreaterThan(order.indexOf('row-level-security-filters'));
            expect(order.indexOf('application-settings')).toBeGreaterThan(order.indexOf('applications'));
        });
    });

    describe('D30: Knowledge Hub Canon autonomy & switched-off settings', () => {
        const settings = readJson<ApplicationSettingSeed[]>('metadata/application-settings/.canon-autonomy-settings.json');
        const byName = new Map(settings.map((s) => [s.fields.Name, s]));

        it('scopes every autonomy setting to Knowledge Hub with unique <=100-char names and uppercase UUID PKs', () => {
            expect(byName.size).toBe(settings.length);
            for (const s of settings) {
                expect(s.fields.ApplicationID).toBe('@lookup:MJ: Applications.Name=Knowledge Hub');
                expect(s.fields.Name.length).toBeLessThanOrEqual(100);
                expect(s.primaryKey.ID).toMatch(/^[0-9A-F-]{36}$/);
            }
        });

        it('initializes every concept-type and proposal-type decision class to Review', () => {
            expect(byName.get('canon.autonomy.defaultMode')?.fields.Value).toBe('Review');

            const registry = byName.get('canon.autonomy.classes')?.fields.Value as {
                defaultMode: string;
                systemMayAutoPromote: boolean;
                conceptTypes: Record<string, string>;
                proposalTypes: Record<string, string>;
            };
            expect(registry.defaultMode).toBe('Review');
            expect(registry.systemMayAutoPromote).toBe(false);

            for (const conceptType of ['Policy', 'Metric', 'Process', 'Role', 'Domain', 'Term', 'Custom']) {
                expect(registry.conceptTypes[conceptType], conceptType).toBe('Review');
                expect(byName.get(`canon.autonomy.class.concept.${conceptType}`)?.fields.Value).toBe('Review');
            }

            const expectedProposalTypes = MJAIAgentLearningCycleProposalSchema.shape.ProposalType.options.map(
                (opt) => opt.value,
            );
            for (const proposalType of expectedProposalTypes) {
                expect(registry.proposalTypes[proposalType], proposalType).toBe('Review');
                const normalizedKey = `canon.autonomy.class.proposal.${proposalType.replace(/\s+/g, '')}`;
                expect(byName.get(normalizedKey)?.fields.Value, normalizedKey).toBe('Review');
            }
        });

        it("keeps every 'What ships switched off' control explicitly false", () => {
            const switchedOffFlags = [
                'canon.autonomy.policyApprovalEnabled',
                'canon.autonomy.aiReviewerApprovalEnabled',
                'canon.autonomy.publishNonHumanApprovals',
                'canon.autonomy.randomHoldoutEnabled',
                'canon.autonomy.dreamingEnabled',
                'canon.autonomy.harnessRefinerEnabled',
                'canon.autonomy.contextResolverEnabled',
                'canon.autonomy.retrospectiveProposalsEnabled',
            ];
            for (const key of switchedOffFlags) {
                const entry = byName.get(key);
                expect(entry, `missing switched-off flag ${key}`).toBeDefined();
                expect(entry?.fields.Value, `${key} must ship OFF ('false')`).toBe('false');
            }
        });
    });
});
