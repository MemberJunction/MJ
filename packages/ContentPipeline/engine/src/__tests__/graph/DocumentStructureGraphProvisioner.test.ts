import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    EntityInfo,
    IMetadataProvider,
    IRunViewProvider,
    RunViewParams,
    RunViewResult,
    UserInfo,
} from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    GraphEngine,
    type ForeignKeyEdgeProviderConfig,
} from '@memberjunction/core-entities';
import {
    BuildDocumentStructureGraphProviderConfigs,
    DOCUMENT_STRUCTURE_DRIVER_CLASS,
    DOCUMENT_STRUCTURE_EDGE_TYPE_NAME,
    DOCUMENT_STRUCTURE_SECTIONS_PROVIDER_NAME,
    DOCUMENT_STRUCTURE_SUBSECTIONS_PROVIDER_NAME,
    EnsureContentSourceDocumentStructureGraph,
    FormatDefaultDocumentStructureGraphName,
} from '../../graph/DocumentStructureGraphProvisioner.js';

const ENTITY_CONTENT_SOURCES_ID = 'E0000001-0000-4000-8000-000000000001';
const ENTITY_ORGS_ID = 'E0000001-0000-4000-8000-000000000002';
const KNOWLEDGE_TYPE_ID = 'GT000001-0000-4000-8000-000000000001';
const SOURCE_A = 'D7500002-C4B0-4F1A-8E2B-100000000005';
const SOURCE_B = 'A1B2C3D4-C4B0-4F1A-8E2B-200000000006';
const SOURCE_C = 'F9E8D7C6-C4B0-4F1A-8E2B-300000000007';
const ORG_1 = '0RG00001-0000-4000-8000-000000000001';
const USER_ALICE_ID = 'U0000001-0000-4000-8000-000000000001';
const ROLE_TENANT_A_ID = 'R0000001-0000-4000-8000-000000000001';

const CALLER = new UserInfo(null, {
    ID: USER_ALICE_ID,
    Name: 'Alice',
    Email: 'alice@example.com',
    Type: 'Owner',
    IsActive: true,
});

interface FakeEntityRecord {
    ID: string;
    [key: string]: unknown;
    NewRecord(): void;
    Save(): Promise<boolean>;
    LatestResult?: { CompleteMessage?: string };
}

class InMemoryProvisionerProvider implements Partial<IMetadataProvider>, Partial<IRunViewProvider> {
    private seq = 0;
    public Tables: Record<string, FakeEntityRecord[]>;

    public constructor() {
        this.Tables = {
            'MJ: Graph Types': [],
            'MJ: Graphs': [],
            'MJ: Graph Edge Providers': [],
            'MJ: Graph Permissions': [],
            'MJ: Graph Links': [],
        };
        this.Tables['MJ: Graph Types'].push(
            this.makeSavedRecord('MJ: Graph Types', { ID: KNOWLEDGE_TYPE_ID, Name: 'Knowledge' }),
        );
    }

    private readonly entities: EntityInfo[] = [
        new EntityInfo({ ID: ENTITY_CONTENT_SOURCES_ID, Name: 'MJ: Content Sources' }),
        new EntityInfo({ ID: ENTITY_ORGS_ID, Name: 'Organizations' }),
    ];

    public EntityByName(name: string): EntityInfo | undefined {
        const lower = name.trim().toLowerCase();
        return this.entities.find((e) => e.Name.toLowerCase() === lower);
    }

    public async GetEntityObject<T extends BaseEntity>(entityName: string): Promise<T> {
        const table = this.Tables[entityName] ?? (this.Tables[entityName] = []);
        const rec = this.makeNewRecord(entityName, table);
        return rec as unknown as T;
    }

    public async RunView<T = Record<string, unknown>>(params: RunViewParams): Promise<RunViewResult<T>> {
        const entityName = params.EntityName ?? '';
        const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
        let rows = [...(this.Tables[entityName] ?? [])];

        const nameEq = /\[Name\] = '([^']+)'/i.exec(filter);
        if (nameEq) {
            rows = rows.filter((r) => String(r['Name'] ?? '').toLowerCase() === nameEq[1].toLowerCase());
        }
        const scopeEntityEq = /\[ScopeEntityID\] = '([^']+)'/i.exec(filter);
        if (scopeEntityEq) {
            rows = rows.filter((r) => r['ScopeEntityID'] != null && UUIDsEqual(String(r['ScopeEntityID']), scopeEntityEq[1]));
        }
        const scopeRecLowerEq = /LOWER\(\[ScopeRecordID\]\) = '([^']+)'/i.exec(filter);
        if (scopeRecLowerEq) {
            rows = rows.filter((r) => String(r['ScopeRecordID'] ?? '').toLowerCase() === scopeRecLowerEq[1].toLowerCase());
        }
        const graphEq = /\[GraphID\] = '([^']+)'/i.exec(filter);
        if (graphEq) {
            rows = rows.filter((r) => r['GraphID'] != null && UUIDsEqual(String(r['GraphID']), graphEq[1]));
        }
        const graphIn = /\[GraphID\] IN \(([^)]*)\)/i.exec(filter);
        if (graphIn) {
            const ids = Array.from(graphIn[1].matchAll(/'([^']*)'/g)).map((m) => NormalizeUUID(m[1]));
            rows = rows.filter((r) => r['GraphID'] != null && ids.includes(NormalizeUUID(String(r['GraphID']))));
        }
        const entityEq = /\[EntityID\] = '([^']+)'/i.exec(filter);
        if (entityEq) {
            rows = rows.filter((r) => r['EntityID'] != null && UUIDsEqual(String(r['EntityID']), entityEq[1]));
        }
        const linkTypeEq = /\[LinkType\] = '([^']+)'/i.exec(filter);
        if (linkTypeEq) {
            rows = rows.filter((r) => String(r['LinkType'] ?? '') === linkTypeEq[1]);
        }

        return {
            Success: true,
            Results: rows as unknown as T[],
            RowCount: rows.length,
            TotalRowCount: rows.length,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };
    }

    public makeSavedRecord(entityName: string, data: Record<string, unknown>): FakeEntityRecord {
        const table = this.Tables[entityName] ?? [];
        const record: FakeEntityRecord = {
            ID: String(data['ID'] ?? ''),
            ...data,
            NewRecord: () => undefined,
            Save: async () => {
                if (!table.includes(record)) {
                    table.push(record);
                }
                return true;
            },
        };
        return record;
    }

    private makeNewRecord(entityName: string, table: FakeEntityRecord[]): FakeEntityRecord {
        const record: FakeEntityRecord = {
            ID: '',
            NewRecord: () => {
                this.seq++;
                record.ID = `10000000-0000-4000-8000-${String(this.seq).padStart(12, '0')}`;
            },
            Save: async () => {
                if (entityName === 'MJ: Graphs') {
                    const nameConflict = table.some(
                        (existing) =>
                            existing !== record &&
                            String(existing['Name'] ?? '').toLowerCase() === String(record['Name'] ?? '').toLowerCase(),
                    );
                    if (nameConflict) {
                        record.LatestResult = { CompleteMessage: `Duplicate graph name '${String(record['Name'])}'` };
                        return false;
                    }
                }
                if (!table.includes(record)) {
                    table.push(record);
                }
                return true;
            },
        };
        return record;
    }
}

describe('DocumentStructureGraphProvisioner', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    describe('FormatDefaultDocumentStructureGraphName', () => {
        it('disambiguates identically named Content Sources across tenants using the scope ID prefix', () => {
            const nameA = FormatDefaultDocumentStructureGraphName('Manual Uploads', SOURCE_A);
            const nameB = FormatDefaultDocumentStructureGraphName('Manual Uploads', SOURCE_B);
            expect(nameA).toBe('Manual Uploads — Document Structure [D7500002]');
            expect(nameB).toBe('Manual Uploads — Document Structure [A1B2C3D4]');
            expect(nameA).not.toBe(nameB);
        });

        it('truncates long source names to stay within the 255-character Graph.Name limit', () => {
            const longName = 'A'.repeat(300);
            const formatted = FormatDefaultDocumentStructureGraphName(longName, SOURCE_A);
            expect(formatted.length).toBeLessThanOrEqual(255);
            expect(formatted.endsWith(' — Document Structure [D7500002]')).toBe(true);
        });
    });

    describe('BuildDocumentStructureGraphProviderConfigs', () => {
        it('builds both Document Sections and Subsections ForeignKeyEdgeProvider specs scoped to a single source', () => {
            const specs = BuildDocumentStructureGraphProviderConfigs(SOURCE_A);
            expect(specs).toHaveLength(2);

            const [sections, subsections] = specs;
            expect(sections.Name).toBe(DOCUMENT_STRUCTURE_SECTIONS_PROVIDER_NAME);
            expect(sections.DriverClass).toBe(DOCUMENT_STRUCTURE_DRIVER_CLASS);
            expect(sections.Sequence).toBe(10);
            expect(sections.Configuration).toEqual({
                SourceEntity: 'MJ: Content Item Chunks',
                ForeignKeyField: 'ContentItemID',
                TargetEntity: 'MJ: Content Items',
                EdgeType: DOCUMENT_STRUCTURE_EDGE_TYPE_NAME,
                Reverse: true,
                Weight: 1,
                ExtraFilter: '[ParentChunkID] IS NULL AND [DeleteStatus] IS NULL',
                MaxRowsPerStep: 1000,
                ScopeFilter: {
                    ForeignKeyField: 'ContentItemID',
                    Field: 'ContentSourceID',
                    Value: SOURCE_A,
                },
            });

            expect(subsections.Name).toBe(DOCUMENT_STRUCTURE_SUBSECTIONS_PROVIDER_NAME);
            expect(subsections.DriverClass).toBe(DOCUMENT_STRUCTURE_DRIVER_CLASS);
            expect(subsections.Sequence).toBe(20);
            expect(subsections.Configuration.ForeignKeyField).toBe('ParentChunkID');
            expect(subsections.Configuration.TargetEntity).toBe('MJ: Content Item Chunks');
            expect(subsections.Configuration.ExtraFilter).toBe('[DeleteStatus] IS NULL');
            expect(subsections.Configuration.ScopeFilter).toEqual({
                ForeignKeyField: 'ContentItemID',
                Field: 'ContentSourceID',
                Value: SOURCE_A,
            });
        });

        it('emits an array ScopeFilter.Value for multi-source graphs and deduplicates case-insensitively', () => {
            const specs = BuildDocumentStructureGraphProviderConfigs([SOURCE_A, SOURCE_B, SOURCE_A.toLowerCase()]);
            expect(specs[0].Configuration.ScopeFilter?.Value).toEqual([SOURCE_A, SOURCE_B]);
            expect(specs[1].Configuration.ScopeFilter?.Value).toEqual([SOURCE_A, SOURCE_B]);
        });

        it('throws when given no non-empty ContentSourceID', () => {
            expect(() => BuildDocumentStructureGraphProviderConfigs([])).toThrow(/ContentSourceID/);
            expect(() => BuildDocumentStructureGraphProviderConfigs('   ')).toThrow(/ContentSourceID/);
        });
    });

    describe('EnsureContentSourceDocumentStructureGraph', () => {
        it('provisions graph, scoped providers, and Source graph link idempotently without global grants', async () => {
            const fakeProvider = new InMemoryProvisionerProvider();
            const refreshSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(undefined);

            const first = await EnsureContentSourceDocumentStructureGraph(
                { ContentSourceID: SOURCE_A, ContentSourceName: 'CWRS Handbook' },
                CALLER,
                fakeProvider as unknown as IMetadataProvider,
            );

            expect(first.Created).toBe(true);
            expect(first.Updated).toBe(true);
            expect(first.Graph.Name).toBe('CWRS Handbook — Document Structure [D7500002]');
            expect(first.Graph.LoadMode).toBe('OnDemand');
            expect(first.Graph.Status).toBe('Active');
            expect(first.Graph.ScopeEntityID).toBe(ENTITY_CONTENT_SOURCES_ID);
            expect(first.Graph.ScopeRecordID).toBe(SOURCE_A);
            expect(first.Providers).toHaveLength(2);
            expect(first.Links).toHaveLength(1);
            expect(first.Links[0].LinkType).toBe('Source');
            expect(first.Links[0].RecordID).toBe(SOURCE_A);
            expect(first.Permissions).toHaveLength(0);
            expect(fakeProvider.Tables['MJ: Graph Permissions']).toHaveLength(0);
            expect(refreshSpy).toHaveBeenCalledTimes(1);

            // Second call is a clean no-op reusing the same graph (even with lowercase UUID input).
            const second = await EnsureContentSourceDocumentStructureGraph(
                { ContentSourceID: SOURCE_A.toLowerCase(), ContentSourceName: 'CWRS Handbook' },
                CALLER,
                fakeProvider as unknown as IMetadataProvider,
            );
            expect(second.Created).toBe(false);
            expect(second.Updated).toBe(false);
            expect(second.Graph.ID).toBe(first.Graph.ID);
            expect(fakeProvider.Tables['MJ: Graphs']).toHaveLength(1);
            expect(fakeProvider.Tables['MJ: Graph Edge Providers']).toHaveLength(2);
            expect(fakeProvider.Tables['MJ: Graph Links']).toHaveLength(1);
            expect(refreshSpy).toHaveBeenCalledTimes(1);
        });

        it('keeps identically named multi-tenant Content Sources completely isolated without Graph.Name collision', async () => {
            const fakeProvider = new InMemoryProvisionerProvider();
            vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(undefined);

            const tenantA = await EnsureContentSourceDocumentStructureGraph(
                { ContentSourceID: SOURCE_A, ContentSourceName: 'Manual Uploads', RefreshEngine: false },
                CALLER,
                fakeProvider as unknown as IMetadataProvider,
            );
            const tenantB = await EnsureContentSourceDocumentStructureGraph(
                { ContentSourceID: SOURCE_B, ContentSourceName: 'Manual Uploads', RefreshEngine: false },
                CALLER,
                fakeProvider as unknown as IMetadataProvider,
            );

            expect(tenantA.Created).toBe(true);
            expect(tenantB.Created).toBe(true);
            expect(tenantA.Graph.ID).not.toBe(tenantB.Graph.ID);
            expect(tenantA.Graph.Name).not.toBe(tenantB.Graph.Name);
            expect(tenantA.Graph.ScopeRecordID).toBe(SOURCE_A);
            expect(tenantB.Graph.ScopeRecordID).toBe(SOURCE_B);
        });

        it('supports custom scope (e.g. per-organization) multi-source graphs and updates providers/links when sources grow', async () => {
            const fakeProvider = new InMemoryProvisionerProvider();
            const refreshSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(undefined);

            const initial = await EnsureContentSourceDocumentStructureGraph(
                {
                    ContentSourceID: SOURCE_A,
                    ContentSourceIDs: [SOURCE_A, SOURCE_B],
                    ContentSourceName: 'Acme Org',
                    ScopeEntityName: 'Organizations',
                    ScopeRecordID: ORG_1,
                },
                CALLER,
                fakeProvider as unknown as IMetadataProvider,
            );
            expect(initial.Created).toBe(true);
            expect(initial.Graph.ScopeEntityID).toBe(ENTITY_ORGS_ID);
            expect(initial.Graph.ScopeRecordID).toBe(ORG_1);
            expect(initial.Links).toHaveLength(2);
            expect(refreshSpy).toHaveBeenCalledTimes(1);

            // Adding a 3rd source reuses the org graph, updates ScopeFilter.Value on both providers, and adds the 3rd link.
            const grown = await EnsureContentSourceDocumentStructureGraph(
                {
                    ContentSourceID: SOURCE_A,
                    ContentSourceIDs: [SOURCE_A, SOURCE_B, SOURCE_C],
                    ContentSourceName: 'Acme Org',
                    ScopeEntityName: 'Organizations',
                    ScopeRecordID: ORG_1,
                },
                CALLER,
                fakeProvider as unknown as IMetadataProvider,
            );
            expect(grown.Created).toBe(false);
            expect(grown.Updated).toBe(true);
            expect(grown.Graph.ID).toBe(initial.Graph.ID);
            expect(grown.Links).toHaveLength(3);
            const updatedConfig = JSON.parse(grown.Providers[0].Configuration!) as ForeignKeyEdgeProviderConfig;
            expect(updatedConfig.ScopeFilter?.Value).toEqual([SOURCE_A, SOURCE_B, SOURCE_C]);
            expect(refreshSpy).toHaveBeenCalledTimes(2);
        });

        it('ensures optional caller-supplied Permissions idempotently and updates changed levels', async () => {
            const fakeProvider = new InMemoryProvisionerProvider();
            vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(undefined);

            const first = await EnsureContentSourceDocumentStructureGraph(
                {
                    ContentSourceID: SOURCE_A,
                    ContentSourceName: 'Restricted Source',
                    Permissions: [{ RoleID: ROLE_TENANT_A_ID, PermissionLevel: 'Read' }],
                    RefreshEngine: false,
                },
                CALLER,
                fakeProvider as unknown as IMetadataProvider,
            );
            expect(first.Permissions).toHaveLength(1);
            expect(first.Permissions[0].RoleID).toBe(ROLE_TENANT_A_ID);
            expect(first.Permissions[0].PermissionLevel).toBe('Read');

            // Re-run upgrading the role grant to 'Use'.
            const upgraded = await EnsureContentSourceDocumentStructureGraph(
                {
                    ContentSourceID: SOURCE_A,
                    ContentSourceName: 'Restricted Source',
                    Permissions: [{ RoleID: ROLE_TENANT_A_ID, PermissionLevel: 'Use' }],
                    RefreshEngine: false,
                },
                CALLER,
                fakeProvider as unknown as IMetadataProvider,
            );
            expect(upgraded.Created).toBe(false);
            expect(upgraded.Updated).toBe(true);
            expect(fakeProvider.Tables['MJ: Graph Permissions']).toHaveLength(1);
            expect(upgraded.Permissions[0].PermissionLevel).toBe('Use');
        });

        it('does not hijack an unrelated Knowledge graph scoped to the same entity', async () => {
            const fakeProvider = new InMemoryProvisionerProvider();
            vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue(undefined);

            // Seed an unrelated Knowledge/OnDemand graph on the same Content Source scope.
            fakeProvider.Tables['MJ: Graphs'].push(
                fakeProvider.makeSavedRecord('MJ: Graphs', {
                    ID: '99999999-0000-4000-8000-000000000001',
                    Name: 'Custom Knowledge Graph',
                    GraphTypeID: KNOWLEDGE_TYPE_ID,
                    LoadMode: 'OnDemand',
                    Status: 'Active',
                    ScopeEntityID: ENTITY_CONTENT_SOURCES_ID,
                    ScopeRecordID: SOURCE_A,
                }),
            );

            const provisioned = await EnsureContentSourceDocumentStructureGraph(
                { ContentSourceID: SOURCE_A, ContentSourceName: 'CWRS Handbook', RefreshEngine: false },
                CALLER,
                fakeProvider as unknown as IMetadataProvider,
            );
            expect(provisioned.Created).toBe(true);
            expect(provisioned.Graph.ID).not.toBe('99999999-0000-4000-8000-000000000001');
            expect(fakeProvider.Tables['MJ: Graphs']).toHaveLength(2);
        });
    });
});
