/**
 * Deterministic unit tests verifying Wave 0.2 Canon metadata contracts:
 * - D3: Graph Permissions domain registration & GraphPermissionProvider parity (including SupportsDeny=true)
 * - D4: UI role default Read on MJ Canon, unbound UI: Accessible Graphs RLS definition for Wave 3,
 *       and UI Read on all 5 graph type tables (Wave 0 seeds permissions and enforces nothing yet)
 * - D30/D32: Knowledge Hub Canon autonomy settings initialized to Review (single source per class;
 *       never-automatic list lives in code, not settings) and 'What ships switched off' flags OFF
 */
import crypto from 'node:crypto';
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
import {
    GRAPH_ACCESSIBLE_CONCEPTS_RLS_FILTER_ID,
    GRAPH_ACCESSIBLE_CONTRADICTION_SWEEP_VERDICTS_RLS_FILTER_ID,
    GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID,
    GRAPH_SUBSUMED_READ_RLS_FILTER_IDS,
    UI_ACCESSIBLE_GRAPH_LINKS_RLS_FILTER_ID,
    UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID,
} from '../graph/GraphEngine.js';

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
        Value: string;
        Comments?: string;
    };
    primaryKey: { ID: string };
    deleteRecord?: { delete: boolean; deletedAt?: string };
}

function readJson<T>(relativePath: string): T {
    return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8')) as T;
}

describe('Wave 0.2 Canon Metadata Contracts', () => {
    describe('D3: Graph Permissions permission domain', () => {
        const domains = readJson<PermissionDomainSeed[]>('metadata/permission-domains/.permission-domains.json');
        const graphDomain = domains.find((d) => d.fields.Name === 'Graph Permissions');

        it('registers Graph Permissions in .permission-domains.json matching GraphPermissionProvider (SupportsDeny=true)', () => {
            expect(graphDomain).toBeDefined();
            const provider = new GraphPermissionProvider();

            expect(graphDomain?.fields.ProviderClassName).toBe('MJGraphPermissionProvider');
            expect(graphDomain?.fields.IsActive).toBe(true);
            expect(graphDomain?.fields.SupportsDeny).toBe(true);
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

    describe('D4 / A27 (Wave 3): Shipped graph grants, bound dual-dialect RLS filters, and graph type table permissions', () => {
        const graphPerms = readJson<GraphPermissionSeed[]>('metadata/graph-permissions/.graph-permissions.json');
        const rlsFilters = readJson<RLSFilterSeed[]>('metadata/row-level-security-filters/.graph-rls-filters.json');
        const entityPerms = readJson<EntityPermissionSeed[]>('metadata/entity-permissions/.canon-graph-permissions.json');
        const syncConfig = readJson<{ directoryOrder: string[] }>('metadata/.mj-sync.json');

        it('seeds deterministic grants for all 3 shipped graphs (UI=Read, Developer=Use, Integration=Use) per A27', () => {
            const expectedGraphs = ['MJ Canon', 'Library Knowledge', 'MJ Schema'] as const;
            expect(graphPerms).toHaveLength(expectedGraphs.length * 3);
            const expectedByRole = [
                { role: 'UI', level: 'Read' },
                { role: 'Developer', level: 'Use' },
                { role: 'Integration', level: 'Use' },
            ] as const;

            for (const graphName of expectedGraphs) {
                for (const { role, level } of expectedByRole) {
                    const match = graphPerms.find(
                        (g) =>
                            g.fields.GraphID === `@lookup:MJ: Graphs.Name=${graphName}` &&
                            g.fields.RoleID === `@lookup:MJ: Roles.Name=${role}`,
                    );
                    expect(match, `${graphName} / ${role}`).toBeDefined();
                    expect(match?.fields.UserID).toBeNull();
                    expect(match?.fields.PermissionLevel).toBe(level);
                    expect(MJGraphPermissionSchema.shape.PermissionLevel.safeParse(match!.fields.PermissionLevel).success).toBe(true);
                    expect(match?.primaryKey.ID).toMatch(/^[0-9A-F-]{36}$/);
                }
            }
        });

        it('defines all 5 graph RLS filters with SQL Server & PostgreSQL PlatformVariants', () => {
            for (const filterName of [
                'UI: Accessible Graphs',
                'UI: Accessible Graph Links',
                'Graph: Accessible Concepts',
                'Graph: Accessible Edges',
                'Graph: Accessible Permissions',
            ]) {
                const filter = rlsFilters.find((f) => f.fields.Name === filterName);
                expect(filter, filterName).toBeDefined();
                expect(filter?.fields.FilterText.trim().length, filterName).toBeGreaterThan(0);

                const variants = JSON.parse(filter!.fields.PlatformVariants!) as {
                    FilterText?: { postgresql?: string };
                };
                expect(typeof variants.FilterText?.postgresql, filterName).toBe('string');
                expect(variants.FilterText!.postgresql!.trim().length, filterName).toBeGreaterThan(0);
            }
        });

        it('pins SHA-256 hashes of UI: Accessible Graphs and Graph: Accessible Edges for graph-permission equivalence', () => {
            // Update CheckGraphPermission / FilterReadableGraphs and this hash together if either RLS filter changes.
            const driftWarning =
                'RLS filter definition changed — update CheckGraphPermission / FilterReadableGraphs and this hash together';
            const expectedFilters = [
                {
                    name: 'UI: Accessible Graphs',
                    id: UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID,
                    filterTextSha256: 'f64f57f30a492398530decb23c078d701c954c539628d04bb0af560a6fee8ead',
                    platformVariantsSha256: 'c426d9b8708e0c859e2f4d25bea0a61fc3329059e8fed1c69ea0768099f02dcb',
                },
                {
                    name: 'Graph: Accessible Edges',
                    id: GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID,
                    filterTextSha256: 'eb2ebd1136f248106d9f0c45f16cbd2c3ebda6a5bac0e2cd722a2787b7391602',
                    platformVariantsSha256: 'beccaa909466273d13f023d2e77a825a86eb7bc24def610278e79241546686af',
                },
            ] as const;

            for (const expected of expectedFilters) {
                const filter = rlsFilters.find((f) => f.fields.Name === expected.name);
                expect(filter, `${expected.name}: ${driftWarning}`).toBeDefined();
                expect(filter!.primaryKey.ID, `${expected.name}: ${driftWarning}`).toBe(expected.id);
                const filterTextHash = crypto.createHash('sha256').update(filter!.fields.FilterText, 'utf8').digest('hex');
                const variantsHash = crypto.createHash('sha256').update(filter!.fields.PlatformVariants ?? '', 'utf8').digest('hex');
                expect(filterTextHash, `${expected.name} FilterText: ${driftWarning}`).toBe(expected.filterTextSha256);
                expect(variantsHash, `${expected.name} PlatformVariants: ${driftWarning}`).toBe(expected.platformVariantsSha256);
            }
        });

        it('exports all 5 stock Graph Read-RLS filter IDs and GRAPH_SUBSUMED_READ_RLS_FILTER_IDS matching .graph-rls-filters.json', () => {
            const expectedReadFilters = [
                { name: 'UI: Accessible Graphs', id: UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID },
                { name: 'UI: Accessible Graph Links', id: UI_ACCESSIBLE_GRAPH_LINKS_RLS_FILTER_ID },
                { name: 'Graph: Accessible Concepts', id: GRAPH_ACCESSIBLE_CONCEPTS_RLS_FILTER_ID },
                { name: 'Graph: Accessible Edges', id: GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID },
                {
                    name: 'Graph: Accessible Contradiction Sweep Verdicts',
                    id: GRAPH_ACCESSIBLE_CONTRADICTION_SWEEP_VERDICTS_RLS_FILTER_ID,
                },
            ] as const;

            expect(Object.isFrozen(GRAPH_SUBSUMED_READ_RLS_FILTER_IDS)).toBe(true);
            expect(GRAPH_SUBSUMED_READ_RLS_FILTER_IDS).toHaveLength(expectedReadFilters.length);
            for (const expected of expectedReadFilters) {
                const filter = rlsFilters.find((f) => f.fields.Name === expected.name);
                expect(filter, expected.name).toBeDefined();
                expect(filter!.primaryKey.ID, expected.name).toBe(expected.id);
                expect(GRAPH_SUBSUMED_READ_RLS_FILTER_IDS).toContain(expected.id);
            }

            // Graph: Accessible Permissions has distinct Approve-role semantics and must NOT be in the 5 Read-RLS allow-list.
            const permsFilter = rlsFilters.find((f) => f.fields.Name === 'Graph: Accessible Permissions');
            expect(permsFilter).toBeDefined();
            expect(GRAPH_SUBSUMED_READ_RLS_FILTER_IDS).not.toContain(permsFilter!.primaryKey.ID);
        });

        it('binds Wave 3 per-graph RLS filters across UI, Developer, and Integration on all 5 graph data entities and preserves unfiltered UI Read on all 5 graph type tables', () => {
            const byEntityAndRole = new Map(
                entityPerms.map((p) => [`${p.fields.EntityID}::${p.fields.RoleID}`, p.fields]),
            );

            const expectedBindings: Array<{ entity: string; filter: string }> = [
                { entity: 'MJ: Graphs', filter: 'UI: Accessible Graphs' },
                { entity: 'MJ: Graph Concepts', filter: 'Graph: Accessible Concepts' },
                { entity: 'MJ: Graph Edges', filter: 'Graph: Accessible Edges' },
                { entity: 'MJ: Graph Links', filter: 'UI: Accessible Graph Links' },
                { entity: 'MJ: Graph Permissions', filter: 'Graph: Accessible Permissions' },
            ];
            for (const { entity, filter } of expectedBindings) {
                for (const role of ['UI', 'Developer', 'Integration']) {
                    const perm = byEntityAndRole.get(
                        `@lookup:MJ: Entities.Name=${entity}::@lookup:MJ: Roles.Name=${role}`,
                    );
                    expect(perm, `${entity} / ${role}`).toBeDefined();
                    expect(perm?.CanRead, `${entity} / ${role}`).toBe(true);
                    expect(perm?.ReadRLSFilterID, `${entity} / ${role}`).toBe(
                        `@lookup:MJ: Row Level Security Filters.Name=${filter}`,
                    );
                }
            }

            for (const typeEntity of [
                'MJ: Graph Types',
                'MJ: Graph Concept Types',
                'MJ: Graph Authority Tiers',
                'MJ: Graph Edge Types',
                'MJ: Graph Edge Type Endpoints',
            ]) {
                const perm = byEntityAndRole.get(
                    `@lookup:MJ: Entities.Name=${typeEntity}::@lookup:MJ: Roles.Name=UI`,
                );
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

    describe('D30/D32/Q2: Knowledge Hub Canon runtime settings & retirement of unused canon.autonomy.* catalog', () => {
        const settingsDir = path.join(REPO_ROOT, 'metadata/application-settings');
        const settingsFiles = fs
            .readdirSync(settingsDir)
            .filter((f) => f.endsWith('.json') && f !== '.mj-sync.json')
            .sort();
        const allSettings = settingsFiles.flatMap((f) =>
            readJson<ApplicationSettingSeed[]>(`metadata/application-settings/${f}`),
        );
        const settings = allSettings.filter((s) => s.deleteRecord?.delete !== true);
        const byName = new Map(settings.map((s) => [s.fields.Name, s]));

        it('marks all 7 unused canon.autonomy.* settings for mj-sync deletion and excludes live canon.autonomy.* keys (Q2)', () => {
            const retiredAutonomyRows = readJson<ApplicationSettingSeed[]>(
                'metadata/application-settings/.canon-autonomy-settings.json',
            );
            expect(retiredAutonomyRows).toHaveLength(7);
            for (const row of retiredAutonomyRows) {
                expect(row.fields.Name.startsWith('canon.autonomy.')).toBe(true);
                expect(row.deleteRecord?.delete).toBe(true);
            }
            expect(byName.has('canon.autonomy.defaultMode')).toBe(false);
            expect(byName.has('canon.autonomy.classes')).toBe(false);
            expect(byName.has('canon.autonomy.publishNonHumanApprovals')).toBe(false);
            expect(byName.has('canon.memory.pendingNoteRoutingEnabled')).toBe(false);

            for (const s of settings) {
                expect(s.fields.Name.startsWith('canon.autonomy.'), `Q2 forbids live ${s.fields.Name} in Application Settings`).toBe(false);
            }
        });

        it('scopes every Knowledge Hub canon.* setting with unique <=100-char names and uppercase UUID PKs, keeping shipped-off switches false', () => {
            const canonSettings = settings.filter((s) => s.fields.Name.startsWith('canon.'));
            const canonByName = new Map(canonSettings.map((s) => [s.fields.Name, s]));
            expect(canonByName.size).toBe(canonSettings.length);
            for (const s of canonSettings) {
                expect(s.fields.ApplicationID).toBe('@lookup:MJ: Applications.Name=Knowledge Hub');
                expect(s.fields.Name.length).toBeLessThanOrEqual(100);
                expect(s.primaryKey.ID).toMatch(/^[0-9A-F-]{36}$/);
            }

            for (const key of [
                'canon.action.governingPoliciesEnabled',
                'canon.learning.harnessRefinerEnabled',
                'canon.contextResolver.enabled',
                'canon.randomHoldout.enabled',
                'canon.retrospective.enabled',
            ]) {
                const entry = byName.get(key);
                expect(entry, `missing switched-off flag ${key}`).toBeDefined();
                expect(entry?.fields.Value, `${key} must ship OFF ('false')`).toBe('false');
            }
            const dreamingEntry = byName.get('canon.learning.dreamingEnabled');
            expect(dreamingEntry, 'missing smart-ON flag canon.learning.dreamingEnabled').toBeDefined();
            expect(dreamingEntry?.fields.Value).toBe('true');
        });

        it('protects canon.*, agentlearning.*, and inbox.* Application Settings writes in both SQL Server and PostgreSQL RLS filters and binds Developer/Integration permissions (Astra R3-M2 / Opus R3-H5,H9)', () => {
            interface AppSettingsRLSFilterSeed {
                fields: { Name: string; Description: string; FilterText: string; PlatformVariants: string };
                primaryKey: { ID: string };
            }
            interface AppSettingsPermissionSeed {
                fields: {
                    EntityID: string;
                    RoleID: string;
                    CanRead: boolean;
                    CanCreate: boolean;
                    CanUpdate: boolean;
                    CanDelete: boolean;
                    ReadRLSFilterID?: string | null;
                    CreateRLSFilterID?: string | null;
                    UpdateRLSFilterID?: string | null;
                    DeleteRLSFilterID?: string | null;
                };
            }

            const filters = readJson<AppSettingsRLSFilterSeed[]>(
                'metadata/row-level-security-filters/.canon-application-settings-rls-filters.json',
            );
            expect(filters).toHaveLength(1);
            const filter = filters[0];
            expect(filter.primaryKey.ID).toBe('82D09D83-9C7F-4331-9FE6-5A3378022451');

            const tsql = filter.fields.FilterText.toLowerCase();
            const variants = JSON.parse(filter.fields.PlatformVariants) as {
                FilterText?: { postgresql?: string };
            };
            const pgSql = (variants.FilterText?.postgresql ?? '').toLowerCase();
            expect(pgSql.length).toBeGreaterThan(0);

            for (const prefix of ['canon.%', 'agentlearning.%', 'inbox.%']) {
                expect(tsql, `SQL Server RLS must protect ${prefix}`).toContain(`not like '${prefix}'`);
                expect(pgSql, `PostgreSQL RLS must protect ${prefix}`).toContain(`not like '${prefix}'`);
            }

            const perms = readJson<AppSettingsPermissionSeed[]>(
                'metadata/entity-permissions/.canon-application-settings-permissions.json',
            );
            const expectedFilterLookup = `@lookup:MJ: Row Level Security Filters.Name=${filter.fields.Name}`;
            const devPerm = perms.find((p) => p.fields.RoleID === '@lookup:MJ: Roles.Name=Developer');
            const intPerm = perms.find((p) => p.fields.RoleID === '@lookup:MJ: Roles.Name=Integration');
            expect(devPerm).toBeDefined();
            expect(devPerm?.fields.ReadRLSFilterID).toBeNull();
            expect(devPerm?.fields.CreateRLSFilterID).toBe(expectedFilterLookup);
            expect(devPerm?.fields.UpdateRLSFilterID).toBe(expectedFilterLookup);
            expect(devPerm?.fields.CanDelete).toBe(false);

            expect(intPerm).toBeDefined();
            expect(intPerm?.fields.ReadRLSFilterID).toBeNull();
            expect(intPerm?.fields.CreateRLSFilterID).toBe(expectedFilterLookup);
            expect(intPerm?.fields.UpdateRLSFilterID).toBe(expectedFilterLookup);
            expect(intPerm?.fields.DeleteRLSFilterID).toBe(expectedFilterLookup);
        });
    });
});
