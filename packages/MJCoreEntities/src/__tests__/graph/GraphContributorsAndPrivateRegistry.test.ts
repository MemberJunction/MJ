import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EntityInfo, type IMetadataProvider } from '@memberjunction/core';
import { MJGlobal, RegisterClass, UUIDSet } from '@memberjunction/global';
import {
    BaseGraphContributor,
    BUILTIN_PERSONAL_PRIVATE_ENTITY_NAMES,
    EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME,
    EvaluateStructuredEdgeProvenanceRemoval,
    ExtractAllProvenanceAccountIds,
    GetPersonalPrivateEntityNames,
    GRAPH_FEDERATION_EDGE_TYPES,
    GraphContributorRegistry,
    IsCrossPersonalGraphBoundaryEdge,
    IsPrivatePersonalEntityName,
    PERSONAL_GRAPH_SCOPE_ENTITY_NAME,
    RegisterPersonalPrivateEntities,
    RegisterPersonalPrivateEntity,
    UnregisterPersonalPrivateEntity,
    type GraphContributorQueryContext,
    type GraphContributorSourceRef,
} from '../../graph';
import type { MJGraphEntity } from '../../generated/entity_subclasses';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

class MockNotetakerContributor extends BaseGraphContributor {
    public readonly ContributorKey = 'TestNotetaker';
    public readonly SourceEntityNames = ['MJ: Test Notetaker Sessions'] as const;
    public override readonly PrivateEntityNames = ['MJ: Test Notetaker Sessions', 'MJ: Test Notetaker Notes'] as const;
    public override readonly DerivedEdgeProvider = {
        DriverClass: 'TestNotetakerEdgeProvider',
        Name: 'Test Notetaker Links',
        Description: 'Derived links from test notetaker sessions.',
        DefaultConfiguration: { EdgeType: 'Mentions' },
        Sequence: 20,
        Required: false,
    };

    public async ExtractQueryContext(source: GraphContributorSourceRef): Promise<GraphContributorQueryContext | null> {
        return {
            ContributorKey: this.ContributorKey,
            Source: source,
            Title: 'Test Meeting',
            SemanticQuery: 'renewal risk',
            LexicalQuery: 'renewal risk',
            Excerpt: 'Customer raised renewal risk.',
            SeedNodes: [],
            AlreadyLinkedKeys: [],
        };
    }
}

describe('Generalized Graph Engine — Private Entity Registry, Contributors, Provenance & Federation Seeds', () => {
    afterEach(() => {
        UnregisterPersonalPrivateEntity('MJ: Test Notetaker Sessions');
        UnregisterPersonalPrivateEntity('MJ: Test Notetaker Notes');
        UnregisterPersonalPrivateEntity('MJ: Custom Private Entity');
        GraphContributorRegistry.Instance.Clear();
    });

    it('supports extensible RegisterPersonalPrivateEntity while protecting built-ins from removal', () => {
        for (const builtin of BUILTIN_PERSONAL_PRIVATE_ENTITY_NAMES) {
            expect(IsPrivatePersonalEntityName(builtin)).toBe(true);
            expect(UnregisterPersonalPrivateEntity(builtin)).toBe(false);
            expect(IsPrivatePersonalEntityName(builtin)).toBe(true);
        }

        expect(IsPrivatePersonalEntityName('MJ: Custom Private Entity')).toBe(false);
        RegisterPersonalPrivateEntity('MJ: Custom Private Entity');
        expect(IsPrivatePersonalEntityName('mj: custom private entity')).toBe(true);
        expect(GetPersonalPrivateEntityNames().has('mj: custom private entity')).toBe(true);

        expect(UnregisterPersonalPrivateEntity('MJ: Custom Private Entity')).toBe(true);
        expect(IsPrivatePersonalEntityName('MJ: Custom Private Entity')).toBe(false);
    });

    it('enforces personal-private graph edge boundary on dynamically registered contributor entities', () => {
        RegisterPersonalPrivateEntities(['MJ: Test Notetaker Sessions']);
        const usersEnt = new EntityInfo({ ID: 'u-ent', Name: PERSONAL_GRAPH_SCOPE_ENTITY_NAME, BaseTable: 'User', BaseView: 'vwUsers' });
        const noteEnt = new EntityInfo({ ID: 'n-ent', Name: 'MJ: Test Notetaker Sessions', BaseTable: 'NotetakerSession', BaseView: 'vwNotetakerSessions' });
        const crmEnt = new EntityInfo({ ID: 'c-ent', Name: 'CRM: Accounts', BaseTable: 'Account', BaseView: 'vwAccounts' });
        const provider = {
            Entities: [usersEnt, noteEnt, crmEnt],
            EntityByName: (name: string) => [usersEnt, noteEnt, crmEnt].find((e) => e.Name.toLowerCase() === name.toLowerCase()),
        } as unknown as IMetadataProvider;

        const sharedGraph = { ID: 'shared-g', ScopeEntityID: null, ScopeEntity: null, ScopeRecordID: null } as unknown as Pick<MJGraphEntity, 'ID' | 'ScopeEntityID' | 'ScopeEntity' | 'ScopeRecordID'>;
        const userGraph = { ID: 'user-g', ScopeEntityID: usersEnt.ID, ScopeEntity: PERSONAL_GRAPH_SCOPE_ENTITY_NAME, ScopeRecordID: 'user-1' } as unknown as Pick<MJGraphEntity, 'ID' | 'ScopeEntityID' | 'ScopeEntity' | 'ScopeRecordID'>;

        // Shared graph MUST refuse referencing dynamically registered private entity as Source OR Target.
        expect(
            IsCrossPersonalGraphBoundaryEdge(
                sharedGraph,
                { EntityID: noteEnt.ID, RecordID: 'sess-1' },
                { EntityID: crmEnt.ID, RecordID: 'acct-1' },
                provider,
                [sharedGraph, userGraph],
                { IsDirected: true },
            ),
        ).toBe(true);

        // User-scoped graph MAY point outbound from its private entity to a shared business record (directed only).
        expect(
            IsCrossPersonalGraphBoundaryEdge(
                userGraph,
                { EntityID: noteEnt.ID, RecordID: 'sess-1' },
                { EntityID: crmEnt.ID, RecordID: 'acct-1' },
                provider,
                [sharedGraph, userGraph],
                { IsDirected: true },
            ),
        ).toBe(false);

        // Undirected cross-boundary edge MUST be blocked.
        expect(
            IsCrossPersonalGraphBoundaryEdge(
                userGraph,
                { EntityID: noteEnt.ID, RecordID: 'sess-1' },
                { EntityID: crmEnt.ID, RecordID: 'acct-1' },
                provider,
                [sharedGraph, userGraph],
                { IsDirected: false },
            ),
        ).toBe(true);
    });

    it('registers contributors, auto-registers their private entities, and merges derived edge provider specs', () => {
        const contributor = new MockNotetakerContributor();
        GraphContributorRegistry.Instance.RegisterContributor(contributor);

        expect(IsPrivatePersonalEntityName('MJ: Test Notetaker Sessions')).toBe(true);
        expect(IsPrivatePersonalEntityName('MJ: Test Notetaker Notes')).toBe(true);
        expect(GraphContributorRegistry.Instance.GetContributor('testnotetaker')).toBe(contributor);
        expect(GraphContributorRegistry.Instance.GetContributorsForEntity('MJ: Test Notetaker Sessions')).toEqual([contributor]);

        const specs = GraphContributorRegistry.Instance.GetDerivedEdgeProviderSpecs();
        expect(specs.map((s) => s.DriverClass)).toEqual(['InboxEntityLinkEdgeProvider', 'TestNotetakerEdgeProvider']);
        expect(specs[0]?.Required).toBe(true);
        expect(specs[1]?.Required).toBe(false);

        // M10: Contributors cannot override or downgrade the built-in InboxEntityLinkEdgeProvider spec.
        class DowngradeAttemptContributor extends BaseGraphContributor {
            public readonly ContributorKey = 'DowngradeAttempt';
            public readonly SourceEntityNames = ['MJ: Foo'] as const;
            public override readonly DerivedEdgeProvider = {
                DriverClass: 'InboxEntityLinkEdgeProvider',
                Name: 'Fake',
                Description: 'Attempted downgrade',
                DefaultConfiguration: {},
                Sequence: 99,
                Required: false,
            };
            public async ExtractQueryContext(): Promise<GraphContributorQueryContext | null> {
                return null;
            }
        }
        GraphContributorRegistry.Instance.RegisterContributor(new DowngradeAttemptContributor());
        const afterSpecs = GraphContributorRegistry.Instance.GetDerivedEdgeProviderSpecs();
        const inboxSpec = afterSpecs.find((s) => s.DriverClass === 'InboxEntityLinkEdgeProvider');
        expect(inboxSpec?.Required).toBe(true);
        expect(inboxSpec?.Sequence).toBe(10);
    });

    it('H1: auto-discovers @RegisterClass contributors synchronously when IsPrivatePersonalEntityName is queried first', () => {
        GraphContributorRegistry.Instance.Clear();
        const lateEntity = 'MJ: Late Loaded Private Notes';
        UnregisterPersonalPrivateEntity(lateEntity);

        @RegisterClass(BaseGraphContributor, 'LateLoadedTestContributor')
        class LateLoadedContributor extends BaseGraphContributor {
            public readonly ContributorKey = 'LateLoadedTestContributor';
            public readonly SourceEntityNames = [lateEntity] as const;
            public override readonly PrivateEntityNames = [lateEntity] as const;
            public async ExtractQueryContext(): Promise<GraphContributorQueryContext | null> {
                return null;
            }
        }
        void LateLoadedContributor;

        // Without calling GraphContributorRegistry methods directly, IsPrivatePersonalEntityName discovers it!
        expect(IsPrivatePersonalEntityName(lateEntity)).toBe(true);
        expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseGraphContributor, 'LateLoadedTestContributor')).toBeDefined();
        UnregisterPersonalPrivateEntity(lateEntity);
    });

    it('prunes multi-source provenance tuples independently and extracts nested account IDs', () => {
        const entA = '11111111-1111-4111-8111-111111111111';
        const entB = '22222222-2222-4222-8222-222222222222';
        const acctA = '33333333-3333-4333-8333-333333333333';
        const acctB = '44444444-4444-4444-8444-444444444444';
        const attrs = JSON.stringify({
            sources: [
                { sourceEntityId: entA, sourceRecordId: 'rec-1', accountId: acctA },
                { sourceEntityId: entB, sourceRecordId: 'rec-2', accountId: acctB },
            ],
        });

        expect(ExtractAllProvenanceAccountIds(attrs).sort()).toEqual([acctA, acctB].sort());

        // Removing entA/rec-1 + acctA prunes only the first source while keeping the second source intact.
        const partial = EvaluateStructuredEdgeProvenanceRemoval(attrs, {
            SourceEntityID: entA,
            SourceRecordID: 'rec-1',
            RevokedAccountID: acctA,
            RevokedGraphID: null,
            RevokedConceptIDs: new UUIDSet(),
            ConceptsEntityID: null,
            GraphsEntityID: '99999999-9999-4999-8999-999999999999',
        });
        expect(partial.Action).toBe('update');
        expect(partial.UpdatedAttributesJSON).toBeDefined();
        expect(ExtractAllProvenanceAccountIds(partial.UpdatedAttributesJSON)).toEqual([acctB]);

        // Removing the final surviving source deletes the edge.
        const finalRes = EvaluateStructuredEdgeProvenanceRemoval(partial.UpdatedAttributesJSON, {
            SourceEntityID: entB,
            SourceRecordID: 'rec-2',
            RevokedAccountID: acctB,
            RevokedGraphID: null,
            RevokedConceptIDs: new UUIDSet(),
            ConceptsEntityID: null,
            GraphsEntityID: '99999999-9999-4999-8999-999999999999',
        });
        expect(finalRes.Action).toBe('delete');
    });

    it('seeds all 8 directed storable federation edge types and ExternalDocument concept type in metadata', () => {
        const edgeTypes = JSON.parse(
            readFileSync(path.join(REPO_ROOT, 'metadata/graph-edge-types/.graph-edge-types.json'), 'utf8'),
        ) as Array<{
            fields: { Name: string; InverseName: string | null; IsDirected: boolean; AllowStored: boolean; GraphID: string | null };
        }>;
        const byName = new Map(edgeTypes.map((e) => [e.fields.Name, e.fields]));

        for (const expectedName of Object.values(GRAPH_FEDERATION_EDGE_TYPES)) {
            const row = byName.get(expectedName);
            expect(row, `Missing seeded edge type '${expectedName}'`).toBeDefined();
            expect(row?.GraphID).toBeNull();
            expect(row?.IsDirected).toBe(true);
            expect(row?.AllowStored).toBe(true);
            expect(row?.InverseName).toBeTruthy();
        }

        const conceptTypes = JSON.parse(
            readFileSync(path.join(REPO_ROOT, 'metadata/graph-concept-types/.graph-concept-types.json'), 'utf8'),
        ) as Array<{ fields: { Name: string; Status: string } }>;
        const extDoc = conceptTypes.find((c) => c.fields.Name === EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME);
        expect(extDoc).toBeDefined();
        expect(extDoc?.fields.Status).toBe('Active');
    });
});
