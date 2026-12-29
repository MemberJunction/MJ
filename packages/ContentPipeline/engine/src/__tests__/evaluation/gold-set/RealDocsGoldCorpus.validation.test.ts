import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    REAL_DOCS_GOLD_CORPUS,
    REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1,
    ScoreGoldSetExtraction,
} from '../../../evaluation/gold-set/index.js';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..', '..', '..', '..');
const EXPECTED_SPOT_CHECKED_DOCS = [
    'real-doc-01-agent-permissions',
    'real-doc-04-alternate-base-views',
    'real-doc-07-canon-semantic-graphs',
];
const EXPECTED_TOTAL_CONCEPTS_V1_2 = 46;
const EXPECTED_TOTAL_EDGES_V1_2 = 24;
const EXPECTED_GLOBAL_SAME_AS_V1_2 = 3;
const EXPECTED_EDGE_TYPES_COUNT = 11;

interface EndpointRow {
    readonly fields: {
        readonly EdgeTypeID: string;
        readonly EntityID: string;
        readonly Side: 'Source' | 'Target';
    };
}

interface EdgeTypeRow {
    readonly fields: {
        readonly Name: string;
    };
    readonly primaryKey: {
        readonly ID: string;
    };
}

function loadAllowedEntityMapByEdgeType(): Map<string, { Source: Set<string>; Target: Set<string> }> {
    const edgeTypes = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/graph-edge-types/.graph-edge-types.json'), 'utf8'),
    ) as EdgeTypeRow[];
    const endpointRows = JSON.parse(
        readFileSync(resolve(REPO_ROOT, 'metadata/graph-edge-type-endpoints/.graph-edge-type-endpoints.json'), 'utf8'),
    ) as EndpointRow[];

    const rules = new Map<string, { Source: Set<string>; Target: Set<string> }>();
    const edgeTypeNameByID = new Map<string, string>();
    for (const et of edgeTypes) {
        edgeTypeNameByID.set(et.primaryKey.ID.trim().toUpperCase(), et.fields.Name);
        rules.set(et.fields.Name, { Source: new Set<string>(), Target: new Set<string>() });
    }
    for (const row of endpointRows) {
        const rawEdgeTypeRef = row.fields.EdgeTypeID.trim();
        const edgeTypeName = rawEdgeTypeRef.startsWith('@lookup:MJ: Graph Edge Types.Name=')
            ? rawEdgeTypeRef.replace('@lookup:MJ: Graph Edge Types.Name=', '')
            : edgeTypeNameByID.get(rawEdgeTypeRef.toUpperCase());
        const entityName = row.fields.EntityID.replace('@lookup:MJ: Entities.Name=', '');
        const entry = edgeTypeName ? rules.get(edgeTypeName) : undefined;
        if (entry) {
            entry[row.fields.Side].add(entityName);
        }
    }
    return rules;
}

describe('RealDocsGoldCorpus v1.2.0 Validation (AC-1B2-2)', () => {
    it('enforces exact v1.2.0 counts after the 29 approved edits and 15 approved additions', () => {
        expect(REAL_DOCS_GOLD_CORPUS.CorpusName).toBe('Canon-Wave0-RealDocs-10');
        expect(REAL_DOCS_GOLD_CORPUS.Version).toBe('1.2.0');
        expect(REAL_DOCS_GOLD_CORPUS.Provenance?.SponsorSpotCheckStatus).toBe('Completed');
        expect(REAL_DOCS_GOLD_CORPUS.Documents).toHaveLength(10);
        expect(REAL_DOCS_GOLD_CORPUS.GlobalSameAsLinks).toHaveLength(EXPECTED_GLOBAL_SAME_AS_V1_2);

        let totalConcepts = 0;
        let totalEdges = 0;
        for (const doc of REAL_DOCS_GOLD_CORPUS.Documents) {
            expect(existsSync(resolve(REPO_ROOT, doc.RepoRelativePath))).toBe(true);
            totalConcepts += doc.Concepts.length;
            totalEdges += doc.Edges.length;
        }
        expect(totalConcepts).toBe(EXPECTED_TOTAL_CONCEPTS_V1_2);
        expect(totalEdges).toBe(EXPECTED_TOTAL_EDGES_V1_2);

        // Historical Wave 0 v1.1.0 corpus snapshot stays frozen alongside v1.2.0
        expect(REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1.Version).toBe('1.1.0');
        expect(REAL_DOCS_GOLD_CORPUS_WAVE0_V1_1.Documents).toHaveLength(10);
    });

    it('applies every approved edit/addition and excludes all 13 unapproved additions from comment 7267242773', () => {
        const docByID = new Map(REAL_DOCS_GOLD_CORPUS.Documents.map((d) => [d.DocumentID, d]));

        // Verify all 15 approved additions exist
        const doc01 = docByID.get('real-doc-01-agent-permissions')!;
        expect(doc01.Concepts.find((c) => c.CanonicalName === 'Multi-Level Prototype Inheritance')?.ConceptType).toBe('Term');
        expect(doc01.Concepts.some((c) => c.CanonicalName === '2×2 RBAC Model' && c.ConceptType === 'Policy')).toBe(true);
        expect(doc01.Edges.some((e) => e.SourceName === '2×2 RBAC Model' && e.EdgeTypeName === 'Governs' && e.TargetName === 'MJ: AI Agent Permissions')).toBe(true);
        expect(doc01.Edges.some((e) => e.SourceName === 'Server-Side Entity Sandbox Guards' && e.EdgeTypeName === 'Governs' && e.TargetName === 'MJ: AI Agents')).toBe(true);
        expect(doc01.Edges.some((e) => e.SourceName === 'Ancestor CanRun Invariant' && e.EdgeTypeName === 'Governs' && e.TargetName === 'MJ: AI Agents')).toBe(true);
        expect(doc01.Edges.some((e) => e.SourceName === 'Row-Level Security Filters' && e.EdgeTypeName === 'Governs' && e.TargetName === 'MJ: AI Agents')).toBe(true);

        const doc02 = docByID.get('real-doc-02-base-entity-server-patterns')!;
        expect(doc02.Edges).toHaveLength(0);
        expect(doc02.Concepts.find((c) => c.CanonicalName === 'Vectorized Entities')?.Synonyms).not.toContain('Embedded Entities');
        expect(doc02.Concepts.some((c) => c.CanonicalName === 'Server-Side BaseEntity Subclass' && c.ConceptType === 'Term')).toBe(true);

        const doc03 = docByID.get('real-doc-03-ai-usage-cost-analytics')!;
        expect(doc03.Concepts.some((c) => c.CanonicalName === 'Consumer Audit')).toBe(false);
        expect(doc03.Concepts.some((c) => c.CanonicalName === 'Own Cost' && c.ConceptType === 'Metric')).toBe(true);
        expect(doc03.Concepts.some((c) => c.CanonicalName === 'Coverage' && c.ConceptType === 'Metric')).toBe(true);
        expect(doc03.Edges.some((e) => e.SourceName === 'AIUsageDaily' && e.EdgeTypeName === 'Measures' && e.TargetName === 'Own Cost')).toBe(true);
        expect(doc03.Edges.some((e) => e.SourceName === 'AIUsageDaily' && e.EdgeTypeName === 'Measures' && e.TargetName === 'Coverage')).toBe(true);

        const doc04 = docByID.get('real-doc-04-alternate-base-views')!;
        expect(doc04.Concepts.find((c) => c.CanonicalName === 'Alternate Base Views')?.Synonyms).toEqual(['ABV']);
        expect(doc04.Concepts.some((c) => c.CanonicalName === 'Fail-Closed View Resolution' && c.ConceptType === 'Policy')).toBe(true);
        expect(doc04.Edges.some((e) => e.SourceName === 'MJ: Entity Alternate Base Views' && e.EdgeTypeName === 'Describes' && e.TargetName === 'Alternate Base Views')).toBe(true);

        const doc05 = docByID.get('real-doc-05-agent-administrator')!;
        expect(doc05.Concepts.some((c) => c.CanonicalName === 'Agent Administrator' && c.ConceptType === 'Role')).toBe(true);
        expect(doc05.Concepts.some((c) => c.CanonicalName === 'Narrow-Only Invariants' && c.ConceptType === 'Policy')).toBe(true);
        expect(doc05.Concepts.some((c) => c.CanonicalName === 'Code-Only Security Seams' && c.ConceptType === 'Policy')).toBe(true);
        expect(doc05.Edges.some((e) => e.SourceName === 'Narrow-Only Invariants' && e.EdgeTypeName === 'Governs' && e.TargetName === 'MJ: AI Agents')).toBe(true);

        const doc06 = docByID.get('real-doc-06-agent-end-user')!;
        expect(doc06.Concepts.some((c) => c.CanonicalName === 'Personal Agent Instance' && c.ConceptType === 'Term')).toBe(true);
        expect(doc06.Concepts.find((c) => c.CanonicalName === 'Personal Agent Instance')?.Synonyms).not.toContain('Catalog Agents');
        expect(doc06.Concepts.find((c) => c.CanonicalName === 'Personal Policy Controls')?.Synonyms).toContain('Personal Agent Policy');
        expect(doc06.Concepts.find((c) => c.CanonicalName === 'Personal Policy Controls')?.Synonyms).not.toContain('AI Agent User Policies');
        expect(doc06.Edges).toEqual([
            { SourceName: 'MJ: AI Agent User Policies', EdgeTypeName: 'Describes', TargetName: 'Personal Policy Controls' },
        ]);

        const doc07 = docByID.get('real-doc-07-canon-semantic-graphs')!;
        expect(doc07.Concepts.some((c) => c.CanonicalName === 'Canon' && c.ConceptType === 'Term')).toBe(true);
        expect(doc07.Concepts.some((c) => c.CanonicalName === 'Artifact to Concept Edge Direction Contract' && c.ConceptType === 'Policy')).toBe(true);
        expect(doc07.Edges.some((e) => e.EdgeTypeName === 'Implements')).toBe(false);
        expect(doc07.Edges.some((e) => e.SourceName === 'Artifact to Concept Edge Direction Contract' && e.EdgeTypeName === 'Governs' && e.TargetName === 'MJ: Graph Edges')).toBe(true);

        const doc08 = docByID.get('real-doc-08-content-pipeline')!;
        expect(doc08.Concepts.some((c) => c.CanonicalName === 'Record Set Processing' && c.ConceptType === 'Process')).toBe(true);
        expect(doc08.Concepts.some((c) => c.CanonicalName === 'Content Pipeline' && c.ConceptType === 'Process' && c.Synonyms.includes('Content Training'))).toBe(true);
        expect(doc08.Concepts.some((c) => c.CanonicalName === 'Field Confidence Scoring' && c.ConceptType === 'Policy')).toBe(true);

        const doc09 = docByID.get('real-doc-09-agent-memory')!;
        expect(doc09.Concepts.find((c) => c.CanonicalName === 'Memory Manager Reconciler')?.Synonyms).not.toContain('Memory Manager');
        expect(doc09.Concepts.some((c) => c.CanonicalName === 'Three-Tier Memory Model' && c.ConceptType === 'Term')).toBe(true);
        expect(doc09.Concepts.some((c) => c.CanonicalName === 'Injectable Note Status Invariant' && c.ConceptType === 'Policy')).toBe(true);
        expect(doc09.Edges.some((e) => e.SourceName === 'Memory Manager' && e.EdgeTypeName === 'Implements' && e.TargetName === 'Memory Manager Reconciler' && e.SourceEntityName === 'MJ: AI Agents')).toBe(true);
        expect(doc09.Edges.some((e) => e.SourceName === 'MJ: AI Agents' && e.EdgeTypeName === 'Describes' && e.TargetName === 'Note Injection Strategy')).toBe(true);
        expect(doc09.Edges.some((e) => e.SourceName === 'Injectable Note Status Invariant' && e.EdgeTypeName === 'Governs' && e.TargetName === 'MJ: AI Agent Notes')).toBe(true);

        const doc10 = docByID.get('real-doc-10-agent-skills-plan-mode')!;
        expect(doc10.Concepts.find((c) => c.CanonicalName === 'Three-Layer Skill Gate')?.Synonyms).not.toContain('Double Activation Gate');
        expect(doc10.Concepts.some((c) => c.CanonicalName === 'Double Activation Gate' && c.ConceptType === 'Policy')).toBe(true);
        expect(doc10.Concepts.some((c) => c.CanonicalName === 'Plan Mode' && c.ConceptType === 'Process')).toBe(true);
        expect(doc10.Edges.some((e) => e.EdgeTypeName === 'Implements')).toBe(false);

        // Verify global Same As link edits (2 removed, 1 updated)
        const sameAsPairs = (REAL_DOCS_GOLD_CORPUS.GlobalSameAsLinks ?? []).map((l) => `${l.LeftName}=${l.RightName}`);
        expect(sameAsPairs).toEqual([
            'Row-Level Security=RLS',
            'Alternate Base Views=ABV',
            'Content Pipeline=Content Training',
        ]);

        // Ensure NONE of the exact 13 unapproved additions from comment 7267242773 entered the gold set
        const exact13UnapprovedByDoc: ReadonlyArray<readonly [string, string]> = [
            ['real-doc-01-agent-permissions', 'Strictest-Wins Policy Ceiling'],
            ['real-doc-02-base-entity-server-patterns', 'Engine-Side Cache Sync'],
            ['real-doc-03-ai-usage-cost-analytics', 'Parallel Parent'],
            ['real-doc-04-alternate-base-views', 'Cache Policy'],
            ['real-doc-04-alternate-base-views', 'Alternate Base View Precedence'],
            ['real-doc-05-agent-administrator', 'Sliding Liveness Watchdog'],
            ['real-doc-06-agent-end-user', 'Primary Instance'],
            ['real-doc-06-agent-end-user', 'Human-in-the-Loop Requests'],
            ['real-doc-06-agent-end-user', 'Memory Precedence'],
            ['real-doc-07-canon-semantic-graphs', 'Concept and Edge Approval Gate'],
            ['real-doc-08-content-pipeline', 'Two-Phase Deletion'],
            ['real-doc-09-agent-memory', 'Memory Precedence'],
            ['real-doc-10-agent-skills-plan-mode', 'Skill'],
        ];
        expect(exact13UnapprovedByDoc).toHaveLength(13);
        for (const [docID, forbiddenConcept] of exact13UnapprovedByDoc) {
            const doc = docByID.get(docID);
            expect(doc, `Missing document '${docID}'`).toBeDefined();
            const names = new Set(doc!.Concepts.map((c) => c.CanonicalName));
            expect(names.has(forbiddenConcept), `Unapproved concept '${forbiddenConcept}' must not be in '${docID}'`).toBe(false);
        }
    });

    it('validates that every gold relationship satisfies metadata/graph-edge-type-endpoints', () => {
        const rules = loadAllowedEntityMapByEdgeType();
        expect(rules.size).toBeGreaterThanOrEqual(EXPECTED_EDGE_TYPES_COUNT);

        for (const doc of REAL_DOCS_GOLD_CORPUS.Documents) {
            const targetEntityByName = new Map(
                (doc.GroundingTargets ?? []).map((t) => [t.Name, t.EntityName]),
            );
            const conceptNames = new Set(doc.Concepts.map((c) => c.CanonicalName));
            const existingNames = new Set((doc.ExistingConcepts ?? []).map((c) => c.Name));

            const inferEntity = (label: string, explicit?: string): string => {
                if (explicit) {
                    return explicit;
                }
                if (targetEntityByName.has(label)) {
                    return targetEntityByName.get(label)!;
                }
                if (conceptNames.has(label) || existingNames.has(label)) {
                    return 'MJ: Graph Concepts';
                }
                throw new Error(`Gold edge endpoint '${label}' in '${doc.DocumentID}' is neither a concept nor a GroundingTarget`);
            };

            for (const edge of doc.Edges) {
                const rule = rules.get(edge.EdgeTypeName);
                expect(rule, `Unknown edge type '${edge.EdgeTypeName}'`).toBeDefined();
                const srcEntity = inferEntity(edge.SourceName, edge.SourceEntityName);
                const tgtEntity = inferEntity(edge.TargetName, edge.TargetEntityName);
                if (rule && rule.Source.size > 0) {
                    expect(
                        rule.Source.has(srcEntity),
                        `Disallowed Source '${srcEntity}' on '${edge.EdgeTypeName}' in '${doc.DocumentID}'`,
                    ).toBe(true);
                }
                if (rule && rule.Target.size > 0) {
                    expect(
                        rule.Target.has(tgtEntity),
                        `Disallowed Target '${tgtEntity}' on '${edge.EdgeTypeName}' in '${doc.DocumentID}'`,
                    ).toBe(true);
                }
            }
        }
    });

    it('keeps domain and authority tier unscored in GoldSetScorer while synchronizing REAL_DOCS_GOLD_SPOT_CHECK.md', () => {
        const spotCheckMarkdown = readFileSync(
            resolve(__dirname, '../../../evaluation/gold-set/REAL_DOCS_GOLD_SPOT_CHECK.md'),
            'utf8',
        );
        expect(spotCheckMarkdown).toContain('Version: 1.2.0');
        expect(spotCheckMarkdown).toContain("SponsorSpotCheckStatus: 'Completed'");
        for (const docID of EXPECTED_SPOT_CHECKED_DOCS) {
            expect(spotCheckMarkdown).toContain(docID);
            const doc = REAL_DOCS_GOLD_CORPUS.Documents.find((d) => d.DocumentID === docID);
            expect(doc).toBeDefined();
            for (const c of doc!.Concepts) {
                expect(spotCheckMarkdown).toContain(c.CanonicalName);
            }
            for (const e of doc!.Edges) {
                expect(spotCheckMarkdown).toContain(e.SourceName);
                expect(spotCheckMarkdown).toContain(e.TargetName);
            }
        }

        // Verify scoring exact match does not evaluate domain or authority tier fields
        const perfectCandidate = {
            ExtractorName: 'GoldParityCheck',
            Documents: REAL_DOCS_GOLD_CORPUS.Documents.map((doc) => ({
                DocumentID: doc.DocumentID,
                Concepts: doc.Concepts.map((c) => ({
                    Name: c.CanonicalName,
                    ConceptType: c.ConceptType,
                    Synonyms: c.Synonyms,
                })),
                Edges: doc.Edges.map((e) => ({
                    SourceName: e.SourceName,
                    EdgeTypeName: e.EdgeTypeName,
                    TargetName: e.TargetName,
                })),
            })),
        };
        const perfectReport = ScoreGoldSetExtraction(REAL_DOCS_GOLD_CORPUS, perfectCandidate, {
            ExcludeProvenanceEdgeTypes: ['SourcedFrom', 'Mentions'],
        });
        expect(perfectReport.MicroConceptMetrics.F1).toBe(1);
        expect(perfectReport.MicroEdgeMetrics.F1).toBe(1);
    });
});
