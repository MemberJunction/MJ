/**
 * @fileoverview Unit tests for Canon Wave 8 Slices 8.1, 8.2, and 8.4:
 * - General `ICanonTaxonomyImporter` interface
 * - W3C SKOS importer (JSON-LD & RDF/XML)
 * - Portable Canon Bundle (`MJ-Canon-Bundle`) importer (MJ#6811)
 * - Apache Ossie `0.1.1` importer (D48: pinned version, dry-run default, no export)
 * - `EvaluateMetricThreshold` across all 8 comparison operators
 */

import { describe, expect, it, vi } from 'vitest';
import {
    APACHE_OSSIE_PINNED_SPEC_VERSION,
    ApacheOssieCanonImporter,
    CANON_BUNDLE_FORMAT,
    CANON_BUNDLE_SCHEMA_VERSION,
    CanonBundleImporter,
    EvaluateMetricThreshold,
    ExportCanonGraphBundle,
    GraphEngine,
    IsRangeComparisonOperator,
    MAX_CANON_IMPORT_PAYLOAD_BYTES,
    NeutralGraphNodeLabel,
    PROPOSAL_LEDGER_ENTITY,
    RunCanonTaxonomyImport,
    SkosCanonImporter,
} from '../../graph';
import * as CoreModule from '@memberjunction/core';
import { RunView, WellKnownUserSource, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';

describe('Wave 8 Slice 8.1 & 8.4: Taxonomy Importers (SKOS, Portable Bundle, Apache Ossie 0.1.1)', () => {
    it('parses W3C SKOS JSON-LD and RDF/XML into concepts, synonyms, Subsets, and RelatedTo edges', () => {
        const skos = new SkosCanonImporter();
        const jsonLdResult = skos.ParseAndValidate({
            '@context': { skos: 'http://www.w3.org/2004/02/skos/core#' },
            'dct:title': 'Wildlife Care Vocabulary',
            '@graph': [
                {
                    '@id': 'urn:skos:wildlife',
                    '@type': 'skos:Concept',
                    'skos:prefLabel': 'Wildlife Rehabilitation',
                    'skos:definition': 'Care and treatment of injured wild animals.',
                    'mj:conceptType': 'Domain',
                },
                {
                    '@id': 'urn:skos:otter-care',
                    '@type': 'skos:Concept',
                    'skos:prefLabel': 'Sea Otter Rehabilitation',
                    'skos:altLabel': ['Otter Rehab', 'Enhydra Care'],
                    'skos:definition': 'Specialized rehabilitation protocol for sea otters.',
                    'skos:broader': { '@id': 'urn:skos:wildlife' },
                    'skos:related': { '@id': 'urn:skos:quarantine' },
                },
                {
                    '@id': 'urn:skos:quarantine',
                    '@type': 'skos:Concept',
                    'skos:prefLabel': 'Quarantine Protocol',
                    'skos:definition': 'Mandatory intake isolation protocol.',
                    'mj:conceptType': 'Policy',
                },
            ],
        });

        expect(jsonLdResult.ValidationErrors).toEqual([]);
        expect(jsonLdResult.Concepts).toHaveLength(3);
        expect(jsonLdResult.Concepts[0].ConceptType).toBe('Domain');
        expect(jsonLdResult.Concepts[1].Synonyms).toEqual(['Otter Rehab', 'Enhydra Care']);
        expect(jsonLdResult.Concepts[2].ConceptType).toBe('Policy');
        expect(jsonLdResult.Edges).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    EdgeTypeName: 'BroaderThan',
                    Source: { Kind: 'Concept', ConceptName: 'Wildlife Rehabilitation' },
                    Target: { Kind: 'Concept', ConceptName: 'Sea Otter Rehabilitation' },
                }),
                expect.objectContaining({
                    EdgeTypeName: 'RelatedTo',
                    Source: { Kind: 'Concept', ConceptName: 'Sea Otter Rehabilitation' },
                    Target: { Kind: 'Concept', ConceptName: 'Quarantine Protocol' },
                }),
            ]),
        );

        const rdfXml = `<?xml version="1.0" encoding="UTF-8"?>
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:skos="http://www.w3.org/2004/02/skos/core#">
  <skos:Concept rdf:about="http://example.org/c/revenue">
    <skos:prefLabel>Recurring Revenue</skos:prefLabel>
    <skos:altLabel>MRR</skos:altLabel>
    <skos:definition>Predictable subscription revenue.</skos:definition>
  </skos:Concept>
  <skos:Concept rdf:about="http://example.org/c/arr">
    <skos:prefLabel>Annual Recurring Revenue</skos:prefLabel>
    <skos:broader rdf:resource="http://example.org/c/revenue"/>
  </skos:Concept>
</rdf:RDF>`;
        const xmlResult = skos.ParseAndValidate(rdfXml);
        expect(xmlResult.ValidationErrors).toEqual([]);
        expect(xmlResult.Concepts).toHaveLength(2);
        expect(xmlResult.Edges).toHaveLength(1);
        expect(xmlResult.Edges[0].EdgeTypeName).toBe('BroaderThan');
    });

    it('validates MJ-Canon-Bundle 1.0.0 schema and refuses malformed bundles', () => {
        const importer = new CanonBundleImporter();
        const valid = importer.ParseAndValidate({
            BundleFormat: CANON_BUNDLE_FORMAT,
            SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
            ExportedAt: '2026-12-04T00:00:00.000Z',
            SourceGraphName: 'Finance Canon',
            AuthorityTiers: [{ Name: 'Board Policy', Rank: 1, Description: null }],
            Concepts: [
                {
                    Name: 'Net Revenue Retention',
                    ConceptType: 'Metric',
                    Description: 'Retained + expansion revenue divided by starting ARR.',
                    Specification: null,
                    Synonyms: ['NRR'],
                    AuthorityTierName: 'Board Policy',
                    ProvenancePointers: [{ EntityName: 'MJ: Content Items', RecordID: 'ci-1', EdgeTypeName: 'SourcedFrom' }],
                },
            ],
            Edges: [],
        });
        expect(valid.ValidationErrors).toEqual([]);
        expect(valid.Concepts).toHaveLength(1);
        expect(valid.Concepts[0].ConceptType).toBe('Metric');

        const invalid = importer.ParseAndValidate({ BundleFormat: 'WrongFormat', SchemaVersion: '9.9.9' });
        expect(invalid.ValidationErrors.length).toBeGreaterThan(0);
    });

    it('parses Apache Ossie 0.1.1 datasets, fields, relationships, and metrics and refuses wrong versions/schema', async () => {
        const ossie = new ApacheOssieCanonImporter();
        const sampleModel = {
            version: APACHE_OSSIE_PINNED_SPEC_VERSION,
            semantic_model: {
                name: 'Revenue Analytics Model',
                datasets: [
                    {
                        name: 'orders',
                        source: 'dw.fact_orders',
                        description: 'Completed customer orders.',
                        primary_key: ['order_id'],
                        fields: [
                            { name: 'order_id', description: 'Unique order identifier.' },
                            { name: 'order_date', dimension: { is_time: true } },
                        ],
                    },
                    {
                        name: 'customers',
                        source: 'dw.dim_customers',
                        primary_key: ['customer_id'],
                        fields: [{ name: 'segment', label: 'Customer Segment', synonyms: ['Tier'] }],
                    },
                ],
                relationships: [
                    {
                        name: 'orders_to_customers',
                        from: 'orders',
                        to: 'customers',
                        from_columns: ['customer_id'],
                        to_columns: ['customer_id'],
                    },
                ],
                metrics: [
                    {
                        name: 'Gross Order Value',
                        dataset: 'orders',
                        expression: 'SUM(orders.amount_usd)',
                        description: 'Total order value in USD.',
                        synonyms: ['GOV'],
                    },
                ],
            },
        };

        const parsed = ossie.ParseAndValidate(sampleModel);
        expect(parsed.ValidationErrors).toEqual([]);
        // 2 datasets + 3 fields + 1 metric = 6 concepts
        expect(parsed.Concepts).toHaveLength(6);
        expect(parsed.Concepts.filter((c) => c.ConceptType === 'Domain')).toHaveLength(2);
        expect(parsed.Concepts.filter((c) => c.ConceptType === 'Term')).toHaveLength(3);
        expect(parsed.Concepts.filter((c) => c.ConceptType === 'Metric')).toHaveLength(1);
        // 3 field->dataset Subsets + 1 relationship RelatedTo + 1 metric->dataset RelatedTo = 5 edges
        expect(parsed.Edges).toHaveLength(5);

        // Wrong spec version MUST be refused with reason (D48 pinned to 0.1.1)
        const badVersion = ossie.ParseAndValidate({ ...sampleModel, version: '0.2.0' });
        expect(badVersion.ValidationErrors.length).toBeGreaterThan(0);
        expect(badVersion.ValidationErrors[0].Message).toContain('0.1.1');

        // Broken relationship dataset ref MUST be refused
        const badRel = ossie.ParseAndValidate({
            version: '0.1.1',
            name: 'Broken Model',
            datasets: [{ name: 'orders', source: 'dw.orders', fields: [] }],
            relationships: [{ name: 'bad', from: 'orders', to: 'nonexistent', from_columns: ['id'], to_columns: ['id'] }],
        });
        expect(badRel.ValidationErrors.length).toBeGreaterThan(0);
        expect(badRel.ValidationErrors[0].Message).toContain('nonexistent');

        // RunCanonTaxonomyImport refuses invalid payload BEFORE touching DB
        const dummyUser = { ID: 'u-1', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const dummyProvider = {} as unknown as IMetadataProvider;
        const refused = await RunCanonTaxonomyImport(
            ossie,
            { version: '0.9.9', name: 'Wrong' },
            { TargetGraphNameOrID: 'MJ Canon' },
            dummyUser,
            dummyProvider,
        );
        expect(refused.Success).toBe(false);
        expect(refused.DryRun).toBe(true);
        expect(refused.WrittenProposalCount).toBe(0);
        expect(refused.ValidationErrors.length).toBeGreaterThan(0);
    });

    it('enforces ADV-3 linear SKOS XML scanning, DOCTYPE refusal, and 5 MiB payload cap', async () => {
        const skos = new SkosCanonImporter();
        // Pathological unclosed tags that would go O(n^2) under polynomial regexes must finish in linear time.
        const pathological = '<skos:Concept rdf:about="urn:x">'.repeat(2500);
        const t0 = Date.now();
        const res = skos.ParseAndValidate(pathological);
        expect(Date.now() - t0).toBeLessThan(1000);
        expect(res.ValidationErrors.length).toBeGreaterThan(0);

        // DOCTYPE / ENTITY refused
        const xxe = '<!DOCTYPE foo [<!ENTITY bar "baz">]><skos:Concept><skos:prefLabel>&bar;</skos:prefLabel></skos:Concept>';
        const xxeRes = skos.ParseAndValidate(xxe);
        expect(xxeRes.ValidationErrors[0]?.Message).toContain('DOCTYPE');

        // > 5 MiB payload refused before parsing or DB access
        const dummyUser = { ID: 'u-1', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const dummyProvider = {} as unknown as IMetadataProvider;
        const huge = 'a'.repeat(MAX_CANON_IMPORT_PAYLOAD_BYTES + 10);
        const hugeRes = await RunCanonTaxonomyImport(
            skos,
            huge,
            { TargetGraphNameOrID: 'MJ Canon' },
            dummyUser,
            dummyProvider,
        );
        expect(hugeRes.Success).toBe(false);
        expect(hugeRes.ValidationErrors[0]?.Path).toBe('Payload');
    });

    it('accepts OSI 0.1.1 semantic_model array shape and rejects unknown nested keys strictly (ADV-10)', () => {
        const ossie = new ApacheOssieCanonImporter();
        const arrayRes = ossie.ParseAndValidate({
            version: '0.1.1',
            semantic_model: [
                {
                    name: 'Model One',
                    datasets: [{ name: 'ds1', source: 'dbo.ds1', fields: [{ name: 'f1' }] }],
                },
            ],
        });
        expect(arrayRes.ValidationErrors).toEqual([]);
        expect(arrayRes.Concepts).toHaveLength(2);

        // Unknown nested key on dataset must be rejected by .strict()
        const unknownKeyRes = ossie.ParseAndValidate({
            version: '0.1.1',
            semantic_model: {
                name: 'Strict Test',
                datasets: [{ name: 'ds1', source: 'dbo.ds1', bogus_extra: true, fields: [] }],
            },
        });
        expect(unknownKeyRes.ValidationErrors.length).toBeGreaterThan(0);
    });

    it('omits hidden SourcedFrom provenance pointers during portable bundle export (ADV-12)', async () => {
        const graphId = '11111111-1111-4111-8111-111111111111';
        const conceptId = '22222222-2222-4222-8222-222222222222';
        const conceptsEntId = '33333333-3333-4333-8333-333333333333';
        const docsEntId = '44444444-4444-4444-8444-444444444444';
        const sourcedFromId = '55555555-5555-4555-8555-555555555555';
        const visibleDocId = '66666666-6666-4666-8666-666666666666';
        const hiddenDocId = '77777777-7777-4777-8777-777777777777';

        const caller = { ID: '88888888-8888-4888-8888-888888888888', Type: 'User', UserRoles: [] } as unknown as UserInfo;
        const mockProvider = {
            ProviderType: 'Database',
            RunView: vi.fn(),
            EntityByName: (n: string) =>
                n === 'MJ: Graph Concepts' ? { ID: conceptsEntId, Name: 'MJ: Graph Concepts' } : undefined,
            EntityByID: (id: string) =>
                id === docsEntId ? { ID: docsEntId, Name: 'MJ: Content Items' } : undefined,
        } as unknown as IMetadataProvider;

        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const keySpy = vi.spyOn(GraphEngine.Instance, 'GetNodeKey').mockImplementation(
            (r) => `${r.EntityName}:${r.RecordID}`,
        );
        const getGraphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockResolvedValue({
            ID: graphId,
            Name: 'Finance Canon',
            Description: null,
        } as unknown as Awaited<ReturnType<typeof GraphEngine.Instance.GetGraphForUser>>);
        const edgeTypesSpy = vi.spyOn(GraphEngine.Instance, 'EdgeTypes', 'get').mockReturnValue([
            { ID: sourcedFromId, Name: 'SourcedFrom' },
        ] as unknown as typeof GraphEngine.Instance.EdgeTypes);
        const filterSpy = vi.spyOn(GraphEngine.Instance, 'FilterNodesForUser').mockImplementation(async (refs) => {
            const map = new Map();
            for (const r of refs) {
                const key = GraphEngine.Instance.GetNodeKey(r);
                if (r.RecordID === hiddenDocId) {
                    // Hidden source record omitted from map
                    continue;
                }
                map.set(key, { IsRedacted: false });
            }
            return map;
        });
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Graph Concepts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: conceptId,
                                Name: 'Gross Margin',
                                ConceptType: 'Metric',
                                Description: 'GM',
                                Specification: null,
                                Synonyms: null,
                                AuthorityTierID: null,
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'e-vis',
                                EdgeTypeID: sourcedFromId,
                                SourceEntityID: conceptsEntId,
                                SourceRecordID: conceptId,
                                TargetEntityID: docsEntId,
                                TargetRecordID: visibleDocId,
                                Description: null,
                                Weight: 1,
                                Status: 'Approved',
                            },
                            {
                                ID: 'e-hid',
                                EdgeTypeID: sourcedFromId,
                                SourceEntityID: conceptsEntId,
                                SourceRecordID: conceptId,
                                TargetEntityID: docsEntId,
                                TargetRecordID: hiddenDocId,
                                Description: null,
                                Weight: 1,
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as RunView);

        try {
            const exp = await ExportCanonGraphBundle(graphId, caller, mockProvider);
            expect(exp.Success).toBe(true);
            expect(exp.Bundle?.Concepts).toHaveLength(1);
            expect(exp.Bundle?.Concepts[0].ProvenancePointers).toEqual([
                { EntityName: 'MJ: Content Items', RecordID: visibleDocId, EdgeTypeName: 'SourcedFrom' },
            ]);
            expect(exp.RedactedOrHiddenCount).toBe(1);
        } finally {
            cfgSpy.mockRestore();
            keySpy.mockRestore();
            getGraphSpy.mockRestore();
            edgeTypesSpy.mockRestore();
            filterSpy.mockRestore();
            rvSpy.mockRestore();
        }
    });
});

describe('Wave 8 Slice 8.2: EvaluateMetricThreshold', () => {
    it('evaluates all 8 comparison operators and identifies range operators accurately', () => {
        expect(EvaluateMetricThreshold(105, 'Greater Than', 100)).toBe(true);
        expect(EvaluateMetricThreshold(100, 'Greater Than', 100)).toBe(false);
        expect(EvaluateMetricThreshold(100, 'Greater Than Or Equal', 100)).toBe(true);
        expect(EvaluateMetricThreshold(95, 'Less Than', 100)).toBe(true);
        expect(EvaluateMetricThreshold(100, 'Less Than Or Equal', 100)).toBe(true);
        expect(EvaluateMetricThreshold(42, 'Equal', 42)).toBe(true);
        expect(EvaluateMetricThreshold(43, 'Not Equal', 42)).toBe(true);
        expect(EvaluateMetricThreshold(50, 'Inside Range', 10, 100)).toBe(true);
        expect(EvaluateMetricThreshold(150, 'Inside Range', 10, 100)).toBe(false);
        expect(EvaluateMetricThreshold(150, 'Outside Range', 10, 100)).toBe(true);
        expect(EvaluateMetricThreshold(50, 'Outside Range', 10, 100)).toBe(false);
        expect(IsRangeComparisonOperator('Inside Range')).toBe(true);
        expect(IsRangeComparisonOperator('Outside Range')).toBe(true);
        expect(IsRangeComparisonOperator('Greater Than')).toBe(false);
    });
});

describe('Slice 5: Taxonomy import permissions, Q3 tier exclusion, open ClaimHash dedup, and hidden-concept zero-leak', () => {
    it('allows DryRun for Read users, refuses DryRun=false without Use, ignores file AuthorityTierName (Q3), skips duplicate open ClaimHashes, and never leaks hidden/redacted concepts', async () => {
        const graphId = '11111111-1111-4111-8111-111111111111';
        const conceptTypeTermId = '22222222-2222-4222-8222-222222222201';
        const broaderThanTypeId = '33333333-3333-4333-8333-333333333301';
        const conceptsEntityId = '44444444-4444-4444-8444-444444444401';
        const hiddenConceptId = '55555555-5555-4555-8555-555555555501';
        const redactedConceptId = '55555555-5555-4555-8555-555555555502';
        const systemUser = { ID: '99999999-9999-4999-8999-999999999900', Name: 'System', Type: 'Owner' } as unknown as UserInfo;
        const readerUser = { ID: '99999999-9999-4999-8999-999999999901', Name: 'Reader', Type: 'User' } as unknown as UserInfo;
        const useUserA = { ID: '99999999-9999-4999-8999-999999999902', Name: 'ImporterA', Type: 'User' } as unknown as UserInfo;
        const useUserB = { ID: '99999999-9999-4999-8999-999999999903', Name: 'ImporterB', Type: 'User' } as unknown as UserInfo;
        const secretConceptName = 'Confidential Acquisitions Formula';
        const redactedConceptName = 'Redacted Board Metric';

        interface StoredProposalRow {
            ID: string;
            ClaimHash: string;
            Status: 'Draft' | 'Verifying' | 'Awaiting Approval' | 'Approved' | 'Rejected';
            UserID: string;
            ProposedPayload: string;
        }
        const storedLedger: StoredProposalRow[] = [];

        const mockProvider = {
            ProviderType: 'Database',
            SupportsEntityTransactions: false,
            RunView: vi.fn(),
            EntityByName: (name: string) =>
                name === 'MJ: Graph Concepts'
                    ? { ID: conceptsEntityId, Name: 'MJ: Graph Concepts' }
                    : name === 'MJ: Graphs'
                      ? { ID: '44444444-4444-4444-8444-444444444402', Name: 'MJ: Graphs' }
                      : name === 'MJ: Graph Concept Types'
                        ? { ID: '44444444-4444-4444-8444-444444444403', Name: 'MJ: Graph Concept Types' }
                        : name === PROPOSAL_LEDGER_ENTITY
                          ? { ID: '44444444-4444-4444-8444-444444444404', Name: PROPOSAL_LEDGER_ENTITY }
                          : undefined,
            GetEntityObject: async () => {
                const obj: Record<string, unknown> = {
                    ID: `prop-${storedLedger.length + 1}`,
                    NewRecord: () => undefined,
                    Save: async () => {
                        storedLedger.push({
                            ID: String(obj.ID),
                            ClaimHash: String(obj.ClaimHash ?? ''),
                            Status: (obj.Status as StoredProposalRow['Status']) ?? 'Awaiting Approval',
                            UserID: String(obj.UserID ?? ''),
                            ProposedPayload: String(obj.ProposedPayload ?? '{}'),
                        });
                        return true;
                    },
                };
                return obj;
            },
        } as unknown as IMetadataProvider;

        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const edgeTypesSpy = vi.spyOn(GraphEngine.Instance, 'EdgeTypes', 'get').mockReturnValue([
            { ID: broaderThanTypeId, Name: 'BroaderThan', AllowStored: true },
        ] as unknown as typeof GraphEngine.Instance.EdgeTypes);
        const validateEndpointSpy = vi.spyOn(GraphEngine.Instance, 'ValidateEdgeEndpoint').mockReturnValue(true);
        const getGraphSpy = vi
            .spyOn(GraphEngine.Instance, 'GetGraphForUser')
            .mockImplementation(async (_ref, user, _aud, _prov, perm) => {
                if (user.ID === readerUser.ID && perm === 'Execute') {
                    return null;
                }
                return { ID: graphId, Name: 'Slice 5 Graph' } as unknown as Awaited<ReturnType<typeof GraphEngine.Instance.GetGraphForUser>>;
            });
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async (params: RunViewParams, user: UserInfo) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: graphId, Name: 'Slice 5 Graph', ScopeEntityID: null, ScopeRecordID: null }] };
                }
                if (params.EntityName === 'MJ: Graph Concepts') {
                    if (user.ID === systemUser.ID) {
                        return {
                            Success: true,
                            Results: [
                                { ID: hiddenConceptId, Name: secretConceptName, Status: 'Rejected' },
                                { ID: redactedConceptId, Name: redactedConceptName, Status: 'Approved' },
                            ],
                        };
                    }
                    // Caller sees neither hiddenConceptId (dropped) nor real name of redactedConceptId (neutralized)
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: redactedConceptId,
                                Name: NeutralGraphNodeLabel('MJ: Graph Concepts', redactedConceptId),
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Graph Concept Types') {
                    return { Success: true, Results: [{ ID: conceptTypeTermId, Name: 'Term' }] };
                }
                if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    const filter = String(params.ExtraFilter ?? '');
                    const matching = storedLedger.filter((row) => filter.toLowerCase().includes(row.ClaimHash.toLowerCase()) || filter.toLowerCase().includes(row.ID.toLowerCase()));
                    // Simulate CanonProposalReadSecurityHook: non-proposer Use-only userB cannot read useUserA's unlinked proposals
                    const visible = user.ID === systemUser.ID
                        ? matching
                        : matching.filter((row) => row.UserID === user.ID);
                    return { Success: true, Results: visible };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as RunView);

        try {
            const importer = new CanonBundleImporter();
            const bundleWithHiddenAndTier = {
                BundleFormat: CANON_BUNDLE_FORMAT,
                SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
                ExportedAt: '2026-12-06T00:00:00.000Z',
                SourceGraphName: 'External Bundle',
                Concepts: [
                    { Name: secretConceptName, ConceptType: 'Term', AuthorityTierName: 'Bylaws' },
                    { Name: redactedConceptName, ConceptType: 'Metric', AuthorityTierName: 'Bylaws' },
                    { Name: 'Clean Imported Concept', ConceptType: 'Term', AuthorityTierName: 'Bylaws' },
                ],
                Edges: [
                    {
                        EdgeTypeName: 'BroaderThan',
                        SourceConceptName: secretConceptName,
                        TargetConceptName: 'Clean Imported Concept',
                    },
                ],
            };

            // 1. Reader (Read only) DryRun succeeds cleanly, skips hidden & redacted without name/status leak, plans Clean Imported Concept
            const readerDryRun = await RunCanonTaxonomyImport(
                importer,
                bundleWithHiddenAndTier,
                { TargetGraphNameOrID: graphId, DryRun: true },
                readerUser,
                mockProvider,
            );
            expect(readerDryRun.Success).toBe(true);
            expect(readerDryRun.DryRun).toBe(true);
            expect(readerDryRun.WrittenProposalCount).toBe(0);
            expect(readerDryRun.PlannedProposalCount).toBe(1);
            expect(readerDryRun.SkippedCount).toBe(3);
            expect(readerDryRun.ConceptOutcomes[0]).toMatchObject({
                Name: '[Not Visible]',
                Status: 'SkippedExisting',
                Reason: 'Concept exists, not visible to you.',
            });
            expect(readerDryRun.ConceptOutcomes[1]).toMatchObject({
                Name: '[Not Visible]',
                Status: 'SkippedExisting',
                Reason: 'Concept exists, not visible to you.',
            });
            expect(readerDryRun.EdgeOutcomes[0]).toMatchObject({
                SourceLabel: 'Concept:[Not Visible]',
                Status: 'SkippedUnresolvedEndpoint',
                ProposalID: null,
                Reason: 'Edge or endpoint exists, not visible to you.',
            });
            const dryRunSerialized = JSON.stringify(readerDryRun);
            expect(dryRunSerialized).not.toContain(secretConceptName);
            expect(dryRunSerialized).not.toContain(redactedConceptName);
            expect(dryRunSerialized).not.toContain('Rejected');

            // 2. Reader (Read without Use) DryRun=false is REFUSED
            const readerWriteRefused = await RunCanonTaxonomyImport(
                importer,
                bundleWithHiddenAndTier,
                { TargetGraphNameOrID: graphId, DryRun: false },
                readerUser,
                mockProvider,
            );
            expect(readerWriteRefused.Success).toBe(false);
            expect(readerWriteRefused.WrittenProposalCount).toBe(0);
            expect(readerWriteRefused.ErrorMessage).toMatch(/hold Use permission/i);

            // 3. Use user writes open proposal without copying file AuthorityTierName (Q3 warning emitted, authorityTierId === null)
            const firstWrite = await RunCanonTaxonomyImport(
                importer,
                {
                    BundleFormat: CANON_BUNDLE_FORMAT,
                    SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
                    ExportedAt: '2026-12-06T00:00:00.000Z',
                    SourceGraphName: 'External Bundle',
                    Concepts: [{ Name: 'Open Concept A', ConceptType: 'Term', AuthorityTierName: 'Bylaws' }],
                    Edges: [],
                },
                { TargetGraphNameOrID: graphId, DryRun: false },
                useUserA,
                mockProvider,
            );
            expect(firstWrite.Success).toBe(true);
            expect(firstWrite.WrittenProposalCount).toBe(1);
            expect(firstWrite.Warnings.join(' ')).toMatch(/Ignored file-supplied AuthorityTierName 'Bylaws'.*Q3/i);
            const savedPayload = JSON.parse(storedLedger[0].ProposedPayload) as Record<string, unknown>;
            expect(savedPayload.authorityTierId).toBeNull();
            expect(savedPayload.sourceAuthorityTierName).toBeUndefined();

            // 4. Same Use user re-importing BEFORE approval gets SkippedOpenProposal (0 written, 0 planned)
            const secondSameUser = await RunCanonTaxonomyImport(
                importer,
                {
                    BundleFormat: CANON_BUNDLE_FORMAT,
                    SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
                    ExportedAt: '2026-12-06T00:00:00.000Z',
                    SourceGraphName: 'External Bundle',
                    Concepts: [{ Name: 'Open Concept A', ConceptType: 'Term' }],
                    Edges: [],
                },
                { TargetGraphNameOrID: graphId, DryRun: false },
                useUserA,
                mockProvider,
            );
            expect(secondSameUser.Success).toBe(true);
            expect(secondSameUser.WrittenProposalCount).toBe(0);
            expect(secondSameUser.PlannedProposalCount).toBe(0);
            expect(secondSameUser.SkippedCount).toBe(1);
            expect(secondSameUser.ConceptOutcomes[0].Status).toBe('SkippedOpenProposal');
            expect(secondSameUser.ConceptOutcomes[0].ProposalID).toBe(storedLedger[0].ID);

            // 5. Different Use user who cannot see user A's unlinked proposal gets unified zero-oracle SkippedExisting without ProposalID/status leak
            const secondOtherUser = await RunCanonTaxonomyImport(
                importer,
                {
                    BundleFormat: CANON_BUNDLE_FORMAT,
                    SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
                    ExportedAt: '2026-12-06T00:00:00.000Z',
                    SourceGraphName: 'External Bundle',
                    Concepts: [{ Name: 'Open Concept A', ConceptType: 'Term' }],
                    Edges: [],
                },
                { TargetGraphNameOrID: graphId, DryRun: false },
                useUserB,
                mockProvider,
            );
            expect(secondOtherUser.WrittenProposalCount).toBe(0);
            expect(secondOtherUser.ConceptOutcomes[0]).toMatchObject({
                Name: '[Not Visible]',
                Status: 'SkippedExisting',
                ProposalID: null,
                Reason: 'Concept exists, not visible to you.',
            });
            expect(storedLedger).toHaveLength(1);
        } finally {
            cfgSpy.mockRestore();
            edgeTypesSpy.mockRestore();
            validateEndpointSpy.mockRestore();
            getGraphSpy.mockRestore();
            sysSpy.mockRestore();
            rvSpy.mockRestore();
        }
    });

    it('enforces H3/H4/C2: ClaimHash graph-rename invariance, undirected RelatedTo & DB-edge dedup, invisible outcome indistinguishability, and monotonic format SourceTrustCeiling clamp', async () => {
        const graphId = '11111111-1111-4111-8111-111111111111';
        const conceptsEntityId = '44444444-4444-4444-8444-444444444401';
        const conceptTermId = '22222222-2222-4222-8222-222222222201';
        const relatedTypeId = '33333333-3333-4333-8333-333333333302';
        const broaderTypeId = '33333333-3333-4333-8333-333333333301';
        const chunkEntityId = '44444444-4444-4444-8444-444444444409';
        const chunkId = '66666666-6666-4666-8666-666666666601';
        const systemUser = { ID: '99999999-9999-4999-8999-999999999900', Name: 'System', Type: 'Owner' } as unknown as UserInfo;
        const userA = { ID: '99999999-9999-4999-8999-999999999901', Name: 'UserA', Type: 'User' } as unknown as UserInfo;
        const userB = { ID: '99999999-9999-4999-8999-999999999902', Name: 'UserB', Type: 'User' } as unknown as UserInfo;

        const storedLedger: Array<{
            ID: string;
            ClaimHash: string;
            Status: 'Draft' | 'Verifying' | 'Awaiting Approval' | 'Approved' | 'Rejected' | 'Applied';
            UserID: string;
            SourceTrustCeiling: string;
            ProposedPayload: string;
        }> = [];
        let graphDisplayName = 'Graph Name v1';
        const conceptAlphaId = '55555555-5555-4555-8555-555555555511';
        const conceptBetaId = '55555555-5555-4555-8555-555555555512';
        const hiddenConceptId = '55555555-5555-4555-8555-555555555513';
        const rejectedRecordConceptId = '55555555-5555-4555-8555-555555555514';
        const deprecatedRecordConceptId = '55555555-5555-4555-8555-555555555515';
        const absentRecordConceptId = '55555555-5555-4555-8555-555555555516';
        let includeNonActiveRecordConcepts = false;
        let forceFailNextCreate = false;

        const mockProvider = {
            ProviderType: 'Database',
            SupportsEntityTransactions: false,
            RunView: vi.fn(),
            EntityByName: (name: string) =>
                name === 'MJ: Graph Concepts'
                    ? { ID: conceptsEntityId, Name: 'MJ: Graph Concepts' }
                    : name === 'MJ: Graph Edges'
                      ? { ID: '44444444-4444-4444-8444-444444444405', Name: 'MJ: Graph Edges' }
                      : name === 'MJ: Graphs'
                        ? { ID: '44444444-4444-4444-8444-444444444402', Name: 'MJ: Graphs' }
                        : name === 'MJ: Graph Concept Types'
                          ? { ID: '44444444-4444-4444-8444-444444444403', Name: 'MJ: Graph Concept Types' }
                          : name === PROPOSAL_LEDGER_ENTITY
                            ? { ID: '44444444-4444-4444-8444-444444444404', Name: PROPOSAL_LEDGER_ENTITY }
                            : name === 'MJ: Content Item Chunks'
                              ? { ID: chunkEntityId, Name: 'MJ: Content Item Chunks' }
                              : name === 'MJ: Content Items'
                                ? { ID: '44444444-4444-4444-8444-444444444410', Name: 'MJ: Content Items' }
                                : name === 'MJ: Content Sources'
                                  ? { ID: '44444444-4444-4444-8444-444444444411', Name: 'MJ: Content Sources' }
                                  : undefined,
            GetEntityObject: async (name: string) => {
                if (name === PROPOSAL_LEDGER_ENTITY) {
                    const obj: Record<string, unknown> = {
                        ID: `prop-h3-${storedLedger.length + 1}`,
                        NewRecord: () => undefined,
                        Save: async () => {
                            if (forceFailNextCreate) {
                                obj.LatestResult = { CompleteMessage: 'Injected secret hidden-concept-name failure' };
                                return false;
                            }
                            storedLedger.push({
                                ID: String(obj.ID),
                                ClaimHash: String(obj.ClaimHash ?? ''),
                                Status: (obj.Status as 'Awaiting Approval') ?? 'Awaiting Approval',
                                UserID: String(obj.UserID ?? ''),
                                SourceTrustCeiling: String(obj.SourceTrustCeiling ?? ''),
                                ProposedPayload: String(obj.ProposedPayload ?? '{}'),
                            });
                            return true;
                        },
                    };
                    return obj;
                }
                return { NewRecord: () => undefined, Save: async () => true };
            },
        } as unknown as IMetadataProvider;

        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const edgeTypesSpy = vi.spyOn(GraphEngine.Instance, 'EdgeTypes', 'get').mockReturnValue([
            { ID: broaderTypeId, Name: 'BroaderThan', AllowStored: true, IsDirected: true },
            { ID: relatedTypeId, Name: 'RelatedTo', AllowStored: true, IsDirected: false },
        ] as unknown as typeof GraphEngine.Instance.EdgeTypes);
        const validateSpy = vi.spyOn(GraphEngine.Instance, 'ValidateEdgeEndpoint').mockReturnValue(true);
        const getGraphSpy = vi.spyOn(GraphEngine.Instance, 'GetGraphForUser').mockImplementation(async () => ({
            ID: graphId,
            Name: graphDisplayName,
        }) as unknown as Awaited<ReturnType<typeof GraphEngine.Instance.GetGraphForUser>>);
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async (params: RunViewParams, user: UserInfo) => {
                if (params.EntityName === 'MJ: Graphs') {
                    return { Success: true, Results: [{ ID: graphId, Name: graphDisplayName, ScopeEntityID: null, ScopeRecordID: null }] };
                }
                const filter = String(params.ExtraFilter ?? '').toLowerCase();
                if (params.EntityName === 'MJ: Graph Concepts') {
                    const baseRows = [
                        { ID: conceptAlphaId, Name: 'Alpha Concept', Status: 'Approved' },
                        { ID: conceptBetaId, Name: 'Beta Concept', Status: 'Approved' },
                        { ID: hiddenConceptId, Name: 'Hidden Concept Z', Status: 'Proposed' },
                    ];
                    const extras = includeNonActiveRecordConcepts
                        ? [
                              { ID: rejectedRecordConceptId, Name: 'Rejected Concept Record', Status: 'Rejected' },
                              { ID: deprecatedRecordConceptId, Name: 'Deprecated Concept Record', Status: 'Deprecated' },
                          ]
                        : [];
                    const visible = baseRows.slice(0, 2).concat(extras);
                    return {
                        Success: true,
                        Results: user.ID === systemUser.ID ? baseRows.concat(extras) : visible,
                    };
                }
                if (params.EntityName === 'MJ: Graph Concept Types') {
                    return { Success: true, Results: [{ ID: conceptTermId, Name: 'Term' }] };
                }
                if (params.EntityName === 'MJ: Graph Edges') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'existing-edge-1',
                                EdgeTypeID: relatedTypeId,
                                SourceEntityID: conceptsEntityId,
                                SourceRecordID: conceptBetaId,
                                TargetEntityID: conceptsEntityId,
                                TargetRecordID: conceptAlphaId,
                                Status: 'Approved',
                            },
                        ],
                    };
                }
                if (params.EntityName === PROPOSAL_LEDGER_ENTITY) {
                    const matched = storedLedger.filter((row) => {
                        const hashMatch = filter.includes(row.ClaimHash.toLowerCase()) || filter.includes(row.ID.toLowerCase());
                        if (!hashMatch) {
                            return false;
                        }
                        if (filter.includes("'rejected'") && !filter.includes("'awaiting approval'")) {
                            return row.Status === 'Rejected';
                        }
                        if (!filter.includes("'rejected'") && filter.includes("'awaiting approval'")) {
                            return row.Status === 'Awaiting Approval' || row.Status === 'Approved';
                        }
                        return true;
                    });
                    const visible = user.ID === systemUser.ID ? matched : matched.filter((r) => r.UserID === user.ID);
                    return { Success: true, Results: visible };
                }
                if (params.EntityName === 'MJ: Content Item Chunks') {
                    return { Success: true, Results: [{ ID: chunkId, ContentItemID: 'item-v' }] };
                }
                if (params.EntityName === 'MJ: Content Items') {
                    return { Success: true, Results: [{ ID: 'item-v', ContentSourceID: 'cs-v' }] };
                }
                if (params.EntityName === 'MJ: Content Sources') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'cs-v',
                                GraphID: graphId,
                                Configuration: JSON.stringify({
                                    GraphOverlay: { Enabled: true, SourceKind: 'GeneralReference', SourceTrustTier: 'Verified Active' },
                                }),
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as RunView);

        try {
            const skos = new SkosCanonImporter();
            // (a) Verified Active Content Source still clamps SKOS proposal SourceTrustCeiling monotonically to 'Untrusted External' (C2)
            const c2Res = await RunCanonTaxonomyImport(
                skos,
                {
                    '@graph': [
                        { '@id': 'urn:c1', '@type': 'skos:Concept', 'skos:prefLabel': 'Backed Skos C1', 'skos:related': { '@id': 'urn:c2' } },
                        { '@id': 'urn:c2', '@type': 'skos:Concept', 'skos:prefLabel': 'Backed Skos C2', 'skos:related': { '@id': 'urn:c1' } },
                    ],
                },
                {
                    TargetGraphNameOrID: graphId,
                    DryRun: false,
                    Sources: [{ Kind: 'Record', EntityID: chunkEntityId, RecordID: chunkId, Role: 'Other', TrustTier: 'Verified Active' }],
                },
                userA,
                mockProvider,
            );
            expect(c2Res.Success).toBe(true);
            expect(c2Res.WrittenProposalCount).toBe(3);
            expect(storedLedger.every((r) => r.SourceTrustCeiling === 'Untrusted External')).toBe(true);

            // (b) Graph rename invariance + existing RelatedTo DB edge suppression + reversed RelatedTo open proposal suppression (H3)
            graphDisplayName = 'Graph Name v2';
            const dupAfterRename = await RunCanonTaxonomyImport(
                new CanonBundleImporter(),
                {
                    BundleFormat: CANON_BUNDLE_FORMAT,
                    SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
                    ExportedAt: '2026-12-06T00:00:00.000Z',
                    SourceGraphName: 'Renamed',
                    Concepts: [
                        { Name: 'Backed   Skos   C1', ConceptType: 'Term' },
                        { Name: 'Backed Skos C2', ConceptType: 'Term' },
                    ],
                    Edges: [
                        { EdgeTypeName: 'RelatedTo', SourceConceptName: 'Backed  Skos C2', TargetConceptName: 'Backed Skos C1', Description: null, Weight: null },
                        { EdgeTypeName: 'RelatedTo', SourceConceptName: 'Alpha Concept', TargetConceptName: 'Beta Concept', Description: null, Weight: null },
                    ],
                },
                { TargetGraphNameOrID: graphId, DryRun: true },
                userA,
                mockProvider,
            );
            expect(dupAfterRename.ConceptOutcomes.every((c) => c.Status === 'SkippedOpenProposal')).toBe(true);
            expect(dupAfterRename.EdgeOutcomes[0].Status).toBe('SkippedOpenProposal');
            expect(dupAfterRename.EdgeOutcomes[1].Status).toBe('SkippedExisting');

            // (c) H4 Indistinguishability across userB: HiddenConcept vs invisible OpenProposal vs invisible RejectedProposal
            storedLedger[1].Status = 'Rejected';
            const oracleCheck = await RunCanonTaxonomyImport(
                new CanonBundleImporter(),
                {
                    BundleFormat: CANON_BUNDLE_FORMAT,
                    SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
                    ExportedAt: '2026-12-06T00:00:00.000Z',
                    SourceGraphName: 'Oracle Test',
                    Concepts: [
                        { Name: 'Hidden Concept Z', ConceptType: 'Term' },
                        { Name: 'Backed Skos C1', ConceptType: 'Term' },
                        { Name: 'Backed Skos C2', ConceptType: 'Term' },
                    ],
                    Edges: [
                        { EdgeTypeName: 'BroaderThan', SourceConceptName: 'Backed Skos C2', TargetConceptName: 'Alpha Concept', Description: null, Weight: null },
                    ],
                },
                { TargetGraphNameOrID: graphId, DryRun: true },
                userB,
                mockProvider,
            );
            expect(oracleCheck.ConceptOutcomes[0]).toEqual(oracleCheck.ConceptOutcomes[1]);
            expect(oracleCheck.ConceptOutcomes[1]).toEqual(oracleCheck.ConceptOutcomes[2]);
            expect(oracleCheck.ConceptOutcomes[0]).toEqual({
                Name: '[Not Visible]',
                ConceptType: 'Term',
                Status: 'SkippedExisting',
                ProposalID: null,
                Reason: 'Concept exists, not visible to you.',
            });
            expect(oracleCheck.EdgeOutcomes[0]).toEqual({
                EdgeTypeName: 'BroaderThan',
                SourceLabel: 'Concept:[Not Visible]',
                TargetLabel: 'Concept:Alpha Concept',
                Status: 'SkippedUnresolvedEndpoint',
                ProposalID: null,
                Reason: 'Edge or endpoint exists, not visible to you.',
            });

            // (d) Failed concept proposal creation logs server error, masks raw error message (1334),
            //     and MUST NOT allow downstream edge targeting it to proceed
            const errLogSpy = vi.spyOn(CoreModule, 'LogError').mockImplementation(() => undefined);
            forceFailNextCreate = true;
            const failedConceptRes = await RunCanonTaxonomyImport(
                new CanonBundleImporter(),
                {
                    BundleFormat: CANON_BUNDLE_FORMAT,
                    SchemaVersion: CANON_BUNDLE_SCHEMA_VERSION,
                    ExportedAt: '2026-12-06T00:00:00.000Z',
                    SourceGraphName: 'Failure Isolation',
                    Concepts: [{ Name: 'Will Fail Concept', ConceptType: 'Term' }],
                    Edges: [{ EdgeTypeName: 'BroaderThan', SourceConceptName: 'Will Fail Concept', TargetConceptName: 'Alpha Concept', Description: null, Weight: null }],
                },
                { TargetGraphNameOrID: graphId, DryRun: false },
                userA,
                mockProvider,
            );
            forceFailNextCreate = false;
            expect(failedConceptRes.Success).toBe(false);
            expect(failedConceptRes.ConceptOutcomes[0].Status).toBe('Error');
            expect(failedConceptRes.ConceptOutcomes[0].Reason).toBe('Failed recording concept proposal; see server logs for details.');
            expect(failedConceptRes.ConceptOutcomes[0].Reason).not.toContain('secret hidden-concept-name');
            expect(errLogSpy).toHaveBeenCalledWith(expect.stringContaining('Injected secret hidden-concept-name failure'));
            errLogSpy.mockRestore();
            expect(failedConceptRes.EdgeOutcomes[0].Status).toBe('SkippedUnresolvedEndpoint');

            // (e) Finding #6 (Slice 5): Kind='Record' endpoint targeting a hidden MJ: Graph Concepts UUID masks
            //     label & suppresses without WouldPropose leak; failed ConceptTypes query fails cleanly.
            const customRecordImporter = {
                Format: 'Custom-Record-Test',
                SpecVersion: '1.0.0',
                DefaultTrustCeiling: 'Untrusted External' as const,
                ParseAndValidate: () => ({
                    Format: 'Custom-Record-Test',
                    SpecVersion: '1.0.0',
                    Concepts: [{ Name: 'Alpha Concept', ConceptType: 'Term' as const }],
                    Edges: [
                        {
                            EdgeTypeName: 'BroaderThan',
                            Source: { Kind: 'Concept' as const, ConceptName: 'Alpha Concept' },
                            Target: { Kind: 'Record' as const, EntityName: 'MJ: Graph Concepts', RecordID: hiddenConceptId },
                        },
                    ],
                    Warnings: [],
                    ValidationErrors: [],
                }),
            };
            const hiddenRecordRes = await RunCanonTaxonomyImport(
                customRecordImporter,
                {},
                { TargetGraphNameOrID: graphId, DryRun: true },
                userB,
                mockProvider,
            );
            expect(hiddenRecordRes.EdgeOutcomes[0]).toEqual({
                EdgeTypeName: 'BroaderThan',
                SourceLabel: 'Concept:Alpha Concept',
                TargetLabel: 'Concept:[Not Visible]',
                Status: 'SkippedUnresolvedEndpoint',
                ProposalID: null,
                Reason: 'Edge or endpoint exists, not visible to you.',
            });

            // (f) Adversarial Issue #3 (Slice 5): Kind='Record' targeting visible Rejected/Deprecated/absent MJ: Graph Concepts fails endpoint validation cleanly
            includeNonActiveRecordConcepts = true;
            const nonActiveRecordImporter = {
                Format: 'Custom-Record-Status-Test',
                SpecVersion: '1.0.0',
                DefaultTrustCeiling: 'Untrusted External' as const,
                ParseAndValidate: () => ({
                    Format: 'Custom-Record-Status-Test',
                    SpecVersion: '1.0.0',
                    Concepts: [{ Name: 'Alpha Concept', ConceptType: 'Term' as const }],
                    Edges: [
                        {
                            EdgeTypeName: 'BroaderThan',
                            Source: { Kind: 'Concept' as const, ConceptName: 'Alpha Concept' },
                            Target: { Kind: 'Record' as const, EntityName: 'MJ: Graph Concepts', RecordID: rejectedRecordConceptId },
                        },
                        {
                            EdgeTypeName: 'BroaderThan',
                            Source: { Kind: 'Concept' as const, ConceptName: 'Alpha Concept' },
                            Target: { Kind: 'Record' as const, EntityName: 'MJ: Graph Concepts', RecordID: deprecatedRecordConceptId },
                        },
                        {
                            EdgeTypeName: 'BroaderThan',
                            Source: { Kind: 'Concept' as const, ConceptName: 'Alpha Concept' },
                            Target: { Kind: 'Record' as const, EntityName: 'MJ: Graph Concepts', RecordID: absentRecordConceptId },
                        },
                    ],
                    Warnings: [],
                    ValidationErrors: [],
                }),
            };
            const nonActiveRecordRes = await RunCanonTaxonomyImport(
                nonActiveRecordImporter,
                {},
                { TargetGraphNameOrID: graphId, DryRun: true },
                userA,
                mockProvider,
            );
            expect(nonActiveRecordRes.PlannedProposalCount).toBe(0);
            expect(nonActiveRecordRes.EdgeOutcomes.map((o) => o.Status)).toEqual([
                'SkippedUnresolvedEndpoint',
                'SkippedUnresolvedEndpoint',
                'SkippedUnresolvedEndpoint',
            ]);
            expect(nonActiveRecordRes.EdgeOutcomes[0].Reason).toMatch(/Rejected \(D68\)/i);
            expect(nonActiveRecordRes.EdgeOutcomes[1].Reason).toMatch(/Deprecated/i);
            expect(nonActiveRecordRes.EdgeOutcomes[2].Reason).toMatch(/not found in target graph/i);
        } finally {
            cfgSpy.mockRestore();
            edgeTypesSpy.mockRestore();
            validateSpy.mockRestore();
            getGraphSpy.mockRestore();
            sysSpy.mockRestore();
            rvSpy.mockRestore();
        }
    });
});
