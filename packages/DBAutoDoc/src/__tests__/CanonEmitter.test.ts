import { describe, expect, it } from 'vitest';
import {
    CanonEmitter,
    RenderCanonProposalMarkdown,
    type UnstructuredCanonSource,
} from '../generators/CanonEmitter.js';
import type { DatabaseDocumentation } from '../types/state.js';

function makeMinimalDoc(
    dbName: string,
    domain: string,
    tables: DatabaseDocumentation['schemas'][number]['tables'],
    extras: Partial<DatabaseDocumentation> = {},
): DatabaseDocumentation {
    return {
        version: '1.0',
        summary: {
            createdAt: '2026-12-14T00:00:00Z',
            lastModified: '2026-12-14T00:00:00Z',
            totalIterations: 1,
            totalPromptsRun: 1,
            totalInputTokens: 100,
            totalOutputTokens: 100,
            totalTokens: 200,
            estimatedCost: 0.01,
            totalSchemas: 1,
            totalTables: tables.length,
            totalColumns: tables.reduce((s, t) => s + t.columns.length, 0),
        },
        database: { name: dbName, server: 'localhost', analyzedAt: '2026-12-14T00:00:00Z', provider: 'sqlserver' },
        seedContext: { businessDomains: [domain] },
        phases: { descriptionGeneration: [] },
        schemas: [{ name: 'dbo', tables, descriptionIterations: [], businessDomains: [domain] }],
        ...extras,
    };
}

describe('CanonEmitter — Simple DBAutoDoc + Unstructured Extractor -> CanonProposalLedger (Step 9 v1)', () => {
    const emitter = new CanonEmitter();

    it('emits idempotent Rank-20 Proposed concepts, Preferred Over legacy edges, discriminator & unmapped OpenQuestions across 3 distinct domains', () => {
        // Domain 1: More Cheese (Association) — structured DB + legacy table + legacy Note + GTQ + unmapped term
        const moreCheeseDoc = makeMinimalDoc('MoreCheese', 'Association', [
            {
                name: 'Members',
                rowCount: 18_500,
                dependsOn: [],
                dependents: [],
                description: 'Master table of association members.',
                descriptionIterations: [],
                columns: [
                    { name: 'ID', dataType: 'int', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                    {
                        name: 'Status',
                        dataType: 'varchar',
                        isNullable: false,
                        isPrimaryKey: false,
                        isForeignKey: false,
                        possibleValues: ['Active', 'Grace', 'Lapsed', 'Pending'],
                        descriptionIterations: [],
                    },
                ],
            },
            {
                name: 'Members_Legacy',
                rowCount: 12_000,
                dependsOn: [],
                dependents: [],
                description: 'Deprecated pre-2022 archive.',
                descriptionIterations: [],
                columns: [
                    { name: 'ID', dataType: 'int', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                ],
            },
        ]);

        const unstructured: UnstructuredCanonSource[] = [
            {
                sourceType: 'markdown_doc',
                sourceId: 'doc-kpi-handbook',
                title: 'Executive KPI Handbook',
                content: [
                    '- **Active Member**: Members with `Status = \'Active\'` who have paid current cycle dues.',
                    '- **Board-Verified Fellow**: Honorary lifetime status tracked only in annual board minutes.',
                ].join('\n'),
            },
            {
                sourceType: 'ground_truth_query',
                sourceId: 'gtq-active-dues',
                title: 'Official Active Member Count',
                content: 'Authoritative active member rollup.',
                sql: "SELECT COUNT(*) FROM dbo.Members WHERE Status = 'Active'",
            },
        ];

        const mcRun1 = emitter.Emit(moreCheeseDoc, { unstructuredSources: unstructured, nowIso: '2026-12-14T00:00:00Z' });
        const mcRun2 = emitter.Emit(moreCheeseDoc, { unstructuredSources: unstructured, nowIso: '2026-12-14T00:00:00Z' });

        // Strictly idempotent & human-governed (Rank 20, Proposed)
        expect(mcRun1).toEqual(mcRun2);
        expect(mcRun1.proposedConcepts.every((c) => c.status === 'Proposed' && c.rank === 20 && c.requiresHumanApproval)).toBe(true);
        expect(mcRun1.proposedEdges.every((e) => e.status === 'Proposed' && e.rank === 20)).toBe(true);

        // Preferred Over legacy table edge + open question
        expect(mcRun1.proposedEdges.some((e) => e.edgeType === 'Preferred Over' && e.fromLabel === 'dbo.Members' && e.toLabel === 'dbo.Members_Legacy')).toBe(true);
        expect(mcRun1.openQuestions.some((q) => q.category === 'legacy-table-preference')).toBe(true);

        // Ambiguous discriminator column (Members.Status) -> OpenQuestion with isFact=false seed
        const discQ = mcRun1.openQuestions.find((q) => q.category === 'ambiguous-discriminator');
        expect(discQ).toBeDefined();
        expect(discQ?.hypothesisSeed.isFact).toBe(false);

        // Unmapped business term ("Board-Verified Fellow") -> OpenQuestion
        expect(mcRun1.openQuestions.some((q) => q.category === 'unmapped-business-term' && q.candidateTarget === 'Board-Verified Fellow')).toBe(true);

        // GTQ -> Measures edge
        expect(mcRun1.proposedEdges.some((e) => e.edgeType === 'Measures' && e.fromLabel === 'Official Active Member Count' && e.toLabel === 'dbo.Members')).toBe(true);

        // Markdown SME review packet renders cleanly
        const md = RenderCanonProposalMarkdown(mcRun1);
        expect(md).toContain('# MJ Canon Proposal Bundle — MoreCheese');
        expect(md).toContain('Open Questions for SME');

        // Domain 2: CASE Conference — non-FK organic key bridge + IsEDP discriminator
        const caseDoc = makeMinimalDoc(
            'CASE_Events',
            'Conferences',
            [
                {
                    name: 'Registrations',
                    rowCount: 45_000,
                    dependsOn: [],
                    dependents: [],
                    descriptionIterations: [],
                    columns: [
                        { name: 'RegID', dataType: 'int', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                        { name: 'IsEDP', dataType: 'bit', isNullable: false, isPrimaryKey: false, isForeignKey: false, possibleValues: [0, 1], descriptionIterations: [] },
                    ],
                },
                {
                    name: 'BadgeScans',
                    rowCount: 120_000,
                    dependsOn: [],
                    dependents: [],
                    descriptionIterations: [],
                    columns: [
                        { name: 'ScanID', dataType: 'int', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                        { name: 'BadgeCode', dataType: 'varchar', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
                    ],
                },
            ],
            {
                organicKeyClusters: [
                    {
                        id: 'ok-1',
                        concept: 'badge_code',
                        normalization: 'LowerCaseTrim',
                        confidence: 0.84,
                        reasoning: 'Matching registration badge identifiers across tables.',
                        maxIntraDistance: 0,
                        members: [
                            { schema: 'dbo', table: 'Registrations', column: 'RegID', participatesInFK: false },
                            { schema: 'dbo', table: 'BadgeScans', column: 'BadgeCode', participatesInFK: false },
                        ],
                    },
                ],
            },
        );
        const caseBundle = emitter.Emit(caseDoc);
        expect(caseBundle.openQuestions.some((q) => q.category === 'ambiguous-discriminator' && q.candidateTarget === 'dbo.Registrations.IsEDP')).toBe(true);
        expect(caseBundle.openQuestions.some((q) => q.category === 'organic-join-bridge')).toBe(true);

        // Domain 3: CVMIC Municipal Insurance — ClaimStatus discriminator + clean note extraction
        const cvmicDoc = makeMinimalDoc('CVMIC_Local', 'Municipal Insurance', [
            {
                name: 'Claims',
                rowCount: 9_200,
                dependsOn: [],
                dependents: [],
                descriptionIterations: [],
                columns: [
                    { name: 'ClaimID', dataType: 'int', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                    {
                        name: 'ClaimStatus',
                        dataType: 'varchar',
                        isNullable: false,
                        isPrimaryKey: false,
                        isForeignKey: false,
                        possibleValues: ['Open', 'Closed', 'Void', 'IncidentOnly'],
                        descriptionIterations: [],
                    },
                ],
            },
        ]);
        const cvmicBundle = emitter.Emit(cvmicDoc, {
            unstructuredSources: [
                {
                    sourceType: 'legacy_note',
                    sourceId: 'note-cvmic-1',
                    title: 'Valid Claims Rule',
                    content: "Valid Claim: Exclude `ClaimStatus = 'Void'` and IncidentOnly records from Claims severity metrics.",
                },
            ],
        });
        expect(cvmicBundle.proposedConcepts.some((c) => c.conceptName === 'Valid Claim' && c.relatedTables.includes('dbo.Claims'))).toBe(true);
        expect(cvmicBundle.openQuestions.some((q) => q.candidateTarget === 'dbo.Claims.ClaimStatus')).toBe(true);
    });
});
