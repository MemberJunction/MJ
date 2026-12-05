/**
 * @fileoverview Unit tests for Canon Wave 8 Slices 8.1, 8.2, and 8.4:
 * - General `ICanonTaxonomyImporter` interface
 * - W3C SKOS importer (JSON-LD & RDF/XML)
 * - Portable Canon Bundle (`MJ-Canon-Bundle`) importer (MJ#6811)
 * - Apache Ossie `0.1.1` importer (D48: pinned version, dry-run default, no export)
 * - `EvaluateMetricThreshold` across all 8 comparison operators
 */

import { describe, expect, it } from 'vitest';
import {
    APACHE_OSSIE_PINNED_SPEC_VERSION,
    ApacheOssieCanonImporter,
    CANON_BUNDLE_FORMAT,
    CANON_BUNDLE_SCHEMA_VERSION,
    CanonBundleImporter,
    EvaluateMetricThreshold,
    IsRangeComparisonOperator,
    RunCanonTaxonomyImport,
    SkosCanonImporter,
} from '../../graph';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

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
                    EdgeTypeName: 'Subsets',
                    Source: { Kind: 'Concept', ConceptName: 'Sea Otter Rehabilitation' },
                    Target: { Kind: 'Concept', ConceptName: 'Wildlife Rehabilitation' },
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
        expect(xmlResult.Edges[0].EdgeTypeName).toBe('Subsets');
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
