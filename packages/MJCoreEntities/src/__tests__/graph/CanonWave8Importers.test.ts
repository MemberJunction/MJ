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
    RunCanonTaxonomyImport,
    SkosCanonImporter,
} from '../../graph';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';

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
