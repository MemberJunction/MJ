/**
 * Comprehensive test suite for Step 9 v2: General Organizational Quotient-Graph Canon Compiler.
 *
 * Verifies every architectural invariant from `step9_v2_quotient_canon_spec.md`:
 *   1. §0 Epistemic Sanitization (blocked direct-K guesses, taint propagation, conflict auto-demotion)
 *   2. §1–§2 Overlapping Link-Community Quotient Graph (shared hubs, zero double-count, Valley UK_* at every layer)
 *   3. §2 Scale-Invariant Regime Detection (tiny doc-mentioned cohorts + high-divergence regimes, no 32-bit MDL trap)
 *   4. §3 All 5 High-Surprise Engines (Connected-Component motifs, Cross-Part Story Unification, Bridge Dynamics,
 *      Active Skeptic 0/1/>=2 + Valley Socket Snapping, & Zero-PII AI Domain-Knowledge Tagging)
 *   5. §5 Privacy & Zero-PII Boundary (sensitive columns, k-anonymity enum gate, PII text scrubbing)
 *   6. §6.2 Attribute-Slice Isolation + §6.3 Incremental Living Updates (`ΔQ`) + Systemic `E` Rollup
 *   7. §7 Blind Ablation Scorecard passing all gates
 */

import { describe, expect, it } from 'vitest';
import type { DatabaseDocumentation, TableDefinition } from '../types/state.js';
import {
    CanonCompilerV2,
    EpistemicSanitizer,
    FilterKAnonymousEnumValues,
    RenderCanonCompilerV2Report,
    SanitizeAggregateResultRows,
    ScrubPIIFromText,
    ValidateReadOnlyAggregateSql,
    type CanonCompilerV2Input,
    type SafeAggregateSqlExecutor,
    type SanitizedDomainAnomalyPacket,
} from '../canon-compiler/index.js';

function makeTable(
    name: string,
    rowCount: number,
    columns: TableDefinition['columns'],
    description = '',
): TableDefinition {
    return {
        name,
        rowCount,
        description,
        columns,
        dependsOn: [],
        dependents: [],
        descriptionIterations: [],
    };
}

function buildMultiModuleEnterpriseDoc(includeLegacySchema = false): DatabaseDocumentation {
    const modernTables: TableDefinition[] = [
        makeTable(
            'Organizations',
            3_200,
            [
                { name: 'ID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                { name: 'ParentOrgID', dataType: 'uniqueidentifier', isNullable: true, isPrimaryKey: false, isForeignKey: true, foreignKeyReferences: { schema: 'crm', table: 'Organizations', column: 'ID' }, descriptionIterations: [] },
                { name: 'Region', dataType: 'nvarchar(30)', isNullable: true, isPrimaryKey: false, isForeignKey: false, possibleValues: ['NA', 'EU', 'AFR', 'APAC', 'LAT'], descriptionIterations: [] },
                { name: 'OriginalJoinDate', dataType: 'date', isNullable: true, isPrimaryKey: false, isForeignKey: false, statistics: { totalRows: 3_200, nullCount: 10, nullPercentage: 0.3, distinctCount: 2_100, uniquenessRatio: 0.65, min: '1976-01-01', max: '2026-11-01', sampleValues: [] }, descriptionIterations: [] },
                { name: 'TaxID', dataType: 'nvarchar(50)', isNullable: true, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] }, // Sensitive — must be excluded!
                { name: 'PrimaryEmail', dataType: 'nvarchar(200)', isNullable: true, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] }, // Sensitive — must be excluded!
                { name: 'LegacyUnusedCode', dataType: 'nvarchar(50)', isNullable: true, isPrimaryKey: false, isForeignKey: false, statistics: { totalRows: 3_200, nullCount: 3_200, nullPercentage: 100, distinctCount: 0, uniquenessRatio: 0, sampleValues: [] }, descriptionIterations: [] }, // Dead 100% null -> E!
            ],
            'Member and partner institutions. Contact admin@example-org.org for overrides.',
        ),
        makeTable(
            'Memberships',
            9_500,
            [
                { name: 'ID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                { name: 'OrganizationID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: false, isForeignKey: true, foreignKeyReferences: { schema: 'crm', table: 'Organizations', column: 'ID' }, descriptionIterations: [] },
                { name: 'MembershipTypeCode', dataType: 'nvarchar(40)', isNullable: false, isPrimaryKey: false, isForeignKey: false, statistics: { totalRows: 9_500, nullCount: 0, nullPercentage: 0, distinctCount: 4, uniquenessRatio: 0.0004, sampleValues: [], valueDistribution: [{ value: 'INST', frequency: 7_200, percentage: 75.8 }, { value: 'EDP_PARTNER', frequency: 1_800, percentage: 18.9 }, { value: 'BOARD_FELLOW', frequency: 12, percentage: 0.13 }, { value: 'VIP_SINGLE_USER', frequency: 2, percentage: 0.02 }] }, descriptionIterations: [] },
                { name: 'Status', dataType: 'nvarchar(20)', isNullable: false, isPrimaryKey: false, isForeignKey: false, possibleValues: ['Active', 'Grace', 'Lapsed'], descriptionIterations: [] },
                { name: 'CycleStartDate', dataType: 'date', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
                { name: 'CycleEndDate', dataType: 'date', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
                { name: 'GraceDate', dataType: 'date', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
            ],
            'Institutional membership terms.',
        ),
        makeTable(
            'Invoices',
            28_000,
            [
                { name: 'ID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                { name: 'OrganizationID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: false, isForeignKey: true, foreignKeyReferences: { schema: 'crm', table: 'Organizations', column: 'ID' }, descriptionIterations: [] },
                { name: 'MembershipID', dataType: 'uniqueidentifier', isNullable: true, isPrimaryKey: false, isForeignKey: true, foreignKeyReferences: { schema: 'crm', table: 'Memberships', column: 'ID' }, descriptionIterations: [] },
                { name: 'TotalAmountUSD', dataType: 'decimal(18,2)', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
                { name: 'InvoiceDate', dataType: 'date', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
            ],
            'Billing invoices.',
        ),
        makeTable(
            'InvoiceLineItems',
            64_000,
            [
                { name: 'ID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                { name: 'InvoiceID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: false, isForeignKey: true, foreignKeyReferences: { schema: 'crm', table: 'Invoices', column: 'ID' }, descriptionIterations: [] },
                { name: 'LineAmountUSD', dataType: 'decimal(18,2)', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
            ],
            'Invoice line items.',
        ),
        makeTable(
            'Events',
            180,
            [
                { name: 'ID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                { name: 'EventStartDate', dataType: 'date', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
                { name: 'Status', dataType: 'nvarchar(20)', isNullable: false, isPrimaryKey: false, isForeignKey: false, possibleValues: ['Open', 'Closed', 'Cancelled'], descriptionIterations: [] },
            ],
            'Conferences and webinars.',
        ),
        makeTable(
            'EventRegistrations',
            42_000,
            [
                { name: 'ID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                { name: 'EventID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: false, isForeignKey: true, foreignKeyReferences: { schema: 'crm', table: 'Events', column: 'ID' }, descriptionIterations: [] },
                { name: 'OrganizationID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: false, isForeignKey: true, foreignKeyReferences: { schema: 'crm', table: 'Organizations', column: 'ID' }, descriptionIterations: [] },
                { name: 'RegistrationPrice', dataType: 'decimal(18,2)', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
                { name: 'RegistrationDate', dataType: 'date', isNullable: false, isPrimaryKey: false, isForeignKey: false, statistics: { totalRows: 42_000, nullCount: 0, nullPercentage: 0, distinctCount: 900, uniquenessRatio: 0.02, min: '1992-06-15', max: '2026-11-01', sampleValues: [] }, descriptionIterations: [] },
            ],
            'Attendee event registrations.',
        ),
        // Intentionally isolated table (0 FKs) to test Connected-Component missing-bridge detection
        makeTable(
            'AwardsSubmissions',
            1_400,
            [
                { name: 'ID', dataType: 'uniqueidentifier', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                { name: 'ExternalOrgCode', dataType: 'nvarchar(60)', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
                { name: 'SubmittedDate', dataType: 'date', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
            ],
            'Annual awards submissions.',
        ),
    ];

    const schemas: DatabaseDocumentation['schemas'] = [
        {
            name: 'crm',
            tables: modernTables,
            businessDomains: ['Association Management'],
            descriptionIterations: [],
        },
    ];

    if (includeLegacySchema) {
        schemas.push({
            name: 'legacy_ams',
            tables: [
                makeTable(
                    'OrderDetail',
                    85_000,
                    [
                        { name: 'OrderNo', dataType: 'int', isNullable: false, isPrimaryKey: true, isForeignKey: false, descriptionIterations: [] },
                        { name: 'MasterCustomerID', dataType: 'nvarchar(40)', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
                        { name: 'OrderDate', dataType: 'date', isNullable: false, isPrimaryKey: false, isForeignKey: false, descriptionIterations: [] },
                        { name: 'RenewalCreatedFlag', dataType: 'char(1)', isNullable: false, isPrimaryKey: false, isForeignKey: false, possibleValues: ['Y', 'N'], descriptionIterations: [] },
                    ],
                    'Legacy pre-2025 AMS orders and renewals.',
                ),
            ],
            businessDomains: ['Legacy AMS'],
            descriptionIterations: [],
        });
    }

    return {
        version: '2.0',
        summary: {
            createdAt: '2026-12-14T00:00:00Z',
            lastModified: '2026-12-14T00:00:00Z',
            totalIterations: 1,
            totalPromptsRun: 0,
            totalInputTokens: 0,
            totalOutputTokens: 0,
            totalTokens: 0,
            estimatedCost: 0,
            totalSchemas: schemas.length,
            totalTables: schemas.reduce((s, sc) => s + sc.tables.length, 0),
            totalColumns: schemas.reduce((s, sc) => s + sc.tables.reduce((c, t) => c + t.columns.length, 0), 0),
        },
        database: { name: 'AssociationDW', server: 'localhost', analyzedAt: '2026-12-14T00:00:00Z', provider: 'sqlserver' },
        phases: { descriptionGeneration: [] },
        schemas,
        organicKeyClusters: includeLegacySchema
            ? [
                  {
                      id: 'ok:legacy-customer',
                      concept: 'MasterCustomerBridge',
                      confidence: 0.99,
                      members: [
                          { schema: 'crm', table: 'Organizations', column: 'ID' },
                          { schema: 'legacy_ams', table: 'OrderDetail', column: 'MasterCustomerID' },
                      ],
                  },
              ]
            : [],
        seedContext: { businessDomains: ['Association Management'] },
    };
}

describe('Step 9 v2 — Epistemic Sanitization & Privacy (§0 & §5)', () => {
    it('mechanically blocks non-fact sources from entering K, enforces taint propagation, and auto-demotes contradicting K rules', () => {
        const sanitizer = new EpistemicSanitizer();

        // 1. Attempt to force an AI domain guess directly into Track K -> MUST be blocked & routed to UK_local!
        const blockedGuess = sanitizer.AdmitAtom({
            Id: 'guess:1',
            Track: 'K',
            Category: 'exploratory-guess',
            Title: 'AI guessed VIP exclusion',
            Statement: 'Exclude VIP rows',
            Target: { EntityOrTable: 'crm.Memberships' },
            SourceKind: 'ai-domain-guess',
            GenericityScore: 0.5,
            ImpactScore: 0.8,
            SurpriseScore: 0.8,
            Witness: { Summary: 'AI analogy' },
            DerivedFromIds: [],
            RequiresHumanApproval: true,
        });
        expect(blockedGuess.Track).toBe('UK_local');
        expect(blockedGuess.IsFact).toBe(false);
        expect(blockedGuess.TaintTrace.some((t) => t.includes('BLOCKED_DIRECT_K'))).toBe(true);

        // 2. Taint propagation: a K derivation depending on UK_local MUST stay UK_local!
        const taintedFromGuess = sanitizer.AdmitAtom({
            Id: 'derived:1',
            Track: 'K',
            Category: 'business-rule',
            Title: 'Derived retention metric',
            Statement: 'Built on top of guess:1',
            Target: { EntityOrTable: 'crm.Memberships' },
            SourceKind: 'verified-statistical-proof',
            GenericityScore: 0.6,
            ImpactScore: 0.9,
            SurpriseScore: 0.5,
            Witness: { Summary: 'Derived from guess' },
            DerivedFromIds: ['guess:1'],
            RequiresHumanApproval: true,
        });
        expect(taintedFromGuess.Track).toBe('UK_local');
        expect(taintedFromGuess.IsFact).toBe(false);
        expect(taintedFromGuess.TaintTrace.some((t) => t.includes('TAINT_FROM_UK_LOCAL'))).toBe(true);

        // 3. Taint propagation from UK_valley fences derivation inside UK_valley!
        const cliff = sanitizer.AdmitAtom({
            Id: 'cliff:1',
            Track: 'UK_valley',
            Category: 'missing-source-socket',
            Title: 'Pre-2025 missing renewals',
            Statement: 'History cut off at 2025-01-01',
            Target: { EntityOrTable: 'crm.Memberships' },
            SourceKind: 'evidential-cliff',
            GenericityScore: 0.5,
            ImpactScore: 0.95,
            SurpriseScore: 0.9,
            Witness: { Summary: '56 < 424' },
            DerivedFromIds: [],
            RequiresHumanApproval: true,
        });
        const fenced = sanitizer.AdmitAtom({
            Id: 'derived:valley',
            Track: 'K',
            Category: 'business-rule',
            Title: '5-year renewal trend',
            Statement: 'Multi-year renewal curve',
            Target: { EntityOrTable: 'crm.Memberships' },
            SourceKind: 'verified-statistical-proof',
            GenericityScore: 0.6,
            ImpactScore: 0.9,
            SurpriseScore: 0.5,
            Witness: { Summary: 'Uses cliff table' },
            DerivedFromIds: [cliff.Id],
            RequiresHumanApproval: true,
        });
        expect(fenced.Track).toBe('UK_valley');
        expect(fenced.IsFact).toBe(false);

        // 4. Conflict auto-demotion: two contradicting K predicates on same target BOTH demote to UK_local!
        sanitizer.AdmitAtom({
            Id: 'k:doc-active',
            Track: 'K',
            Category: 'business-rule',
            Title: 'Doc Active Member',
            Statement: 'Doc says Status = Active only',
            SqlPredicate: "Status = 'Active'",
            Target: { EntityOrTable: 'crm.Memberships', Attribute: 'Status' },
            SourceKind: 'declared-schema',
            GenericityScore: 0.8,
            ImpactScore: 0.9,
            SurpriseScore: 0.3,
            Witness: { Summary: 'Glossary' },
            DerivedFromIds: [],
            RequiresHumanApproval: true,
        });
        sanitizer.AdmitAtom({
            Id: 'k:slide-active',
            Track: 'K',
            Category: 'business-rule',
            Title: 'Slide Active Member',
            Statement: 'Board slide matches Active + Grace',
            SqlPredicate: "Status IN ('Active', 'Grace')",
            Target: { EntityOrTable: 'crm.Memberships', Attribute: 'Status' },
            SourceKind: 'report-tomography-unique',
            GenericityScore: 0.6,
            ImpactScore: 0.95,
            SurpriseScore: 0.5,
            Witness: { Summary: 'Matches 2,710' },
            DerivedFromIds: [],
            RequiresHumanApproval: true,
        });

        const demoted = sanitizer.DemoteContradictingKnowns();
        expect(demoted).toBe(1);
        expect(sanitizer.GetAtom('k:doc-active')?.Track).toBe('UK_local');
        expect(sanitizer.GetAtom('k:slide-active')?.Track).toBe('UK_local');
        expect(sanitizer.GetAtom('k:doc-active')?.ConflictWithAtomId).toBe('k:slide-active');

        const audit = sanitizer.BuildAuditReport({ KIds: [], UKLocalIds: [], UKValleyIds: [], EIds: [] });
        expect(audit.ZeroFactContaminationVerified).toBe(true);
        expect(audit.BlockedDirectKPromotions).toBe(1);
        expect(audit.DemotedConflictsCount).toBe(1);
        expect(audit.TaintedDerivationsContained).toBe(2);
    });

    it('scrubs PII/secrets and enforces k-anonymity on enum values (§5)', () => {
        const scrubbed = ScrubPIIFromText(
            'Contact jane.doe@assoc.org or 555-234-5678, SSN 123-45-6789, key sk-abcdef12345678901234',
        );
        expect(scrubbed.ScrubCount).toBe(4);
        expect(scrubbed.CleanText).not.toContain('jane.doe@assoc.org');
        expect(scrubbed.CleanText).not.toContain('123-45-6789');
        expect(scrubbed.CleanText).not.toContain('sk-abcdef');

        const counts = new Map([
            ['INST', 7_200],
            ['EDP_PARTNER', 1_800],
            ['VIP_SINGLE_USER', 2], // Below k=10 -> MUST be suppressed!
            ['secret@mail.com', 50], // PII format -> MUST be suppressed!
        ]);
        const gated = FilterKAnonymousEnumValues({
            ColumnName: 'MembershipTypeCode',
            RawValues: [...counts.keys()],
            ValueCounts: counts,
            IsGovernedEnum: false,
            Privacy: { DataSharingLevel: 'schema-and-profiles', KAnonymityFloor: 10, MaxEnumCardinality: 30 },
        });
        expect(gated.AllowedValues).toEqual(['INST', 'EDP_PARTNER']);
        expect(gated.SuppressedCount).toBe(2);
    });
});

describe('Step 9 v2 — Full Recursive Quotient-Graph Compilation, 5 Engines, & Blind Ablation', () => {
    it('builds overlapping Quotient Graph, catches all 5 high-surprise patterns, isolates Attribute-Slices, and passes Blind Ablation', async () => {
        const capturedPackets: SanitizedDomainAnomalyPacket[] = [];
        const compiler = new CanonCompilerV2();

        const blindInput: CanonCompilerV2Input = {
            OrganizationName: 'Global University Association',
            DomainHint: 'Higher-Ed Institutional Association',
            DatabaseDoc: buildMultiModuleEnterpriseDoc(false),
            UnstructuredSources: [
                {
                    sourceType: 'markdown_doc',
                    sourceId: 'doc:glossary',
                    title: 'Executive Definitions',
                    content: [
                        '- **Board Fellow**: Distinguished honorary board cohort tracked in Memberships (`MembershipTypeCode = \'BOARD_FELLOW\'`).',
                        '- **Chapter Accreditation Tier**: External accreditation status maintained outside the warehouse.',
                    ].join('\n'),
                },
            ],
            ReportBenchmarks: [
                {
                    BenchmarkId: 'bm:active-members',
                    SourceTitle: 'Weekly Membership Slide',
                    MetricName: 'Active Institutional Members',
                    TargetTableHint: 'crm.Memberships',
                    AsOfDate: '2026-09-08',
                    TotalObserved: 2_710,
                    CandidateWorlds: [
                        {
                            WorldId: 'w1',
                            Label: 'Active+Grace Direct Only',
                            SqlPredicate: "Status IN ('Active','Grace') AND ParentOrgID IS NULL",
                            ClauseCount: 2,
                            EvaluatedTotal: 2_708,
                            UnfilteredUpperBound: 3_200,
                        },
                        {
                            WorldId: 'w2',
                            Label: 'Active Only',
                            SqlPredicate: "Status = 'Active'",
                            ClauseCount: 1,
                            EvaluatedTotal: 2_310,
                            UnfilteredUpperBound: 3_200,
                        },
                    ],
                },
                {
                    BenchmarkId: 'bm:edp-tie',
                    SourceTitle: 'Total Contact Reach Slide',
                    MetricName: 'Total Reachable Contacts',
                    TargetTableHint: 'crm.Organizations',
                    AsOfDate: '2026-09-08',
                    TotalObserved: 81_152,
                    CandidateWorlds: [
                        {
                            WorldId: 'tie1',
                            Label: 'Include EDP Partners',
                            SqlPredicate: "Region IS NOT NULL",
                            ClauseCount: 1,
                            EvaluatedTotal: 82_308,
                        },
                        {
                            WorldId: 'tie2',
                            Label: 'Exclude EDP Partners',
                            SqlPredicate: "Region IS NOT NULL AND MembershipTypeCode NOT LIKE 'EDP_%'",
                            ClauseCount: 2,
                            EvaluatedTotal: 80_624,
                        },
                    ],
                },
                {
                    BenchmarkId: 'bm:fy26-renewals',
                    SourceTitle: 'FY26 July Renewal Pool Slide',
                    MetricName: 'FY26 July Renewals',
                    TargetTableHint: 'crm.Memberships',
                    AsOfDate: '2025-07-31',
                    TotalObserved: 424,
                    CandidateWorlds: [
                        {
                            WorldId: 'ren1',
                            Label: 'All crm.Memberships in Jul 2025',
                            SqlPredicate: "CycleStartDate BETWEEN '2025-07-01' AND '2025-07-31'",
                            ClauseCount: 1,
                            EvaluatedTotal: 56,
                            UnfilteredUpperBound: 56,
                            EarliestDataDate: '2025-01-15',
                        },
                    ],
                },
            ],
            RegimeObservations: [
                {
                    ObservationId: 'obs:edp-pricing',
                    TableQualified: 'crm.Invoices',
                    DiscriminatorColumn: 'MembershipTypeCode',
                    TargetMetricColumn: 'TotalAmountUSD',
                    SlicePredicate: "MembershipTypeCode = 'EDP_PARTNER'",
                    SliceLabel: 'EDP_PARTNER',
                    SliceRowCount: 1_800,
                    TotalRowCount: 28_000,
                    SliceMetricMean: 450,
                    BaselineMetricMean: 2_350,
                    EffectSizeEtaSq: 0.24,
                    PValue: 1e-12,
                },
                {
                    // Tiny 12-row cohort (would be ERASED by 32-bit MDL!) rescued by External Doc Override!
                    ObservationId: 'obs:board-fellows',
                    TableQualified: 'crm.Memberships',
                    DiscriminatorColumn: 'MembershipTypeCode',
                    TargetMetricColumn: 'Status',
                    SlicePredicate: "MembershipTypeCode = 'BOARD_FELLOW'",
                    SliceLabel: 'BOARD_FELLOW',
                    SliceRowCount: 12,
                    TotalRowCount: 9_500,
                    SliceMetricMean: 0,
                    BaselineMetricMean: 2_350,
                    EffectSizeEtaSq: 0.004,
                    PValue: 0.08,
                    IsMentionedInDocs: true,
                },
            ],
            TemporalObservations: [
                {
                    ObservationId: 'tmp:fy-jul1',
                    FromTable: 'crm.Memberships',
                    ToTable: 'crm.Memberships',
                    Kind: 'fiscal-clock',
                    Description: 'Membership cycles concentrate 5.2× on July 1 fiscal year start.',
                    FiscalStartMonth: 7,
                    ConcentrationRatio: 5.2,
                    SupportCount: 9_500,
                },
                {
                    ObservationId: 'tmp:grace-122',
                    FromTable: 'crm.Memberships',
                    ToTable: 'crm.Memberships',
                    Kind: 'grace-offset',
                    Description: 'GraceDate = CycleEndDate + 122 days holds on 99.8% of membership terms.',
                    MedianLagDays: 122,
                    SatisfactionRate: 0.998,
                    SupportCount: 9_500,
                },
                {
                    ObservationId: 'tmp:event-renewal-lift',
                    FromTable: 'crm.EventRegistrations',
                    ToTable: 'crm.Memberships',
                    Kind: 'behavioral-lift',
                    Description: 'Institutions attending annual conferences renew at 3.8× the rate of non-attendees.',
                    LiftMultiplier: 3.8,
                    SupportCount: 2_400,
                },
            ],
            ErrorObservations: [
                {
                    // §6.2 Attribute-Slice Isolation: Attendance=K while Price=$0 migrated cell -> E + UK_valley!
                    ObservationId: 'err:migrated-event-price',
                    TableQualified: 'crm.EventRegistrations',
                    Attribute: 'RegistrationPrice',
                    SlicePredicate: "CreatedBy = 'IMPORT_REGISTRANTS'",
                    DefectKind: 'zeroed-migration-cell',
                    AffectedRows: 700,
                    TotalRows: 42_000,
                    Detail: '700 migrated registrations have RegistrationPrice zeroed to $0 during migration.',
                    UnaffectedSiblingAttribute: 'Attendance',
                },
            ],
            DomainTagger: async (packets) => {
                capturedPackets.push(...packets);
                return packets.map((p) => ({
                    PacketId: p.PacketId,
                    SuggestedRuleTitle: `AI Domain Guess: Corporate Sponsor / Non-Voting Cohort (${p.NodeLabel})`,
                    SuggestedHypothesis:
                        'In associations, a distinct $450 cohort sitting beside $2,350 institutional dues is typically a Corporate/Educational Partner tier excluded from voting institutional member counts.',
                    CounterfactualImpactNote: 'Separating sponsors avoids inflating institutional membership counts by ~18%',
                    RecommendedTrack: 'UK_local',
                    SurpriseScore: 0.95,
                }));
            },
            NowIso: '2026-12-14T22:00:00Z',
        };

        const result = await compiler.Compile(blindInput);

        // 1. Verify §0 & §5 Sanitization Audit
        expect(result.SanitizationAudit.ZeroFactContaminationVerified).toBe(true);
        expect(result.SanitizationAudit.ZeroRollupDoubleCountVerified).toBe(true);
        expect(result.SanitizationAudit.HiddenFieldsExcluded).toBeGreaterThanOrEqual(2); // TaxID + PrimaryEmail
        expect(result.SanitizationAudit.EnumValuesSuppressedByKAnonymity).toBeGreaterThanOrEqual(1); // VIP_SINGLE_USER
        expect(result.SanitizationAudit.PiiStringsScrubbed).toBeGreaterThanOrEqual(1); // admin@example-org.org

        // 2. Verify Zero PII reached the Domain Tagger!
        expect(capturedPackets.length).toBeGreaterThan(0);
        const packetJson = JSON.stringify(capturedPackets);
        expect(packetJson).not.toContain('admin@example-org.org');
        expect(packetJson).not.toContain('VIP_SINGLE_USER');
        expect(packetJson).not.toContain('TaxID');

        // 3. Verify Track K: unique tomography match, Jul 1 fiscal clock, 122d grace law
        const kIds = Object.keys(result.AtomsById).filter((id) => result.AtomsById[id].Track === 'K');
        expect(kIds.some((id) => id.includes('bm-active-members'))).toBe(true);
        expect(kIds.some((id) => id.includes('tmp-fy-jul1'))).toBe(true);
        expect(kIds.some((id) => id.includes('tmp-grace-122'))).toBe(true);

        // 4. Verify Track UK_local: Skeptic 2-way tie (EDP), tiny 12-row Board Fellows rescued,
        //    Disconnected Awards component, Umbrella Story Unification, & AI Domain Guesses (ALL IsFact: false!)
        expect(result.SMECardsAndHypotheses.every((c) => c.HypothesisSeed.IsFact === false)).toBe(true);
        const allUkLocalText = Object.values(result.AtomsById)
            .filter((a) => a.Track === 'UK_local')
            .map((a) => `${a.Title} ${a.Statement}`)
            .join('\n');
        expect(allUkLocalText).toContain('Total Reachable Contacts');
        expect(allUkLocalText).toContain('BOARD_FELLOW');
        expect(allUkLocalText).toContain('AwardsSubmissions');
        expect(allUkLocalText).toContain('Corporate Sponsor');

        // 5. Verify Track UK_valley (Unknown Type 2): FY26 56 < 424 deficit predicting 2025-01-15 cutoff,
        //    migrated $0 RegistrationPrice socket (preserving Attendance!), and unmapped Chapter Accreditation Tier
        const valleyText = result.ValleySocketsAndGuardrails.map(
            (v) => `${v.Socket.EntityScope} ${v.Socket.PredictedCutoffDate ?? ''} ${v.RuntimeFenceInstruction}`,
        ).join('\n');
        expect(valleyText).toContain('2025-01-15');
        expect(valleyText).toContain('RegistrationPrice');
        expect(valleyText).toContain('Attendance');
        expect(valleyText).toContain('Chapter Accreditation Tier');

        // 6. Verify Track E: Dead column + sentinel dates + 0.2% grace law outliers + systemic sentinel rollup!
        const errText = result.StewardHygieneQueue.map((e) => `${e.Scope} ${e.DefectSummary}`).join('\n');
        expect(errText).toContain('LegacyUnusedCode');
        expect(errText).toContain('1976-01-01');
        expect(errText).toContain('1992-06-15');
        expect(errText).toContain('systemic-rollup');
        // Valid structural null column ParentOrgID MUST NOT be flagged as an error!
        expect(errText).not.toContain('ParentOrgID');

        // 7. Verify Non-Canon Executive Brief carries the 3.8× behavioral lift!
        expect(result.ExecutiveBrief.HeadlineInsights.some((d) => d.LiftMultiplier === 3.8)).toBe(true);

        // 8. Verify §7 Blind Ablation Scorecard passes EVERY gate!
        const scorecard = compiler.ScoreBlindAblation(result, {
            ExpectedKnownPredicates: ['ParentOrgID IS NULL', 'July 1', '122-Day'],
            ExpectedBusinessRuleGuessKeywords: ['EDP', 'Corporate Sponsor', 'Total Reachable Contacts'],
            ExpectedMissingSourceCutoffDates: ['2025-01-15', 'Chapter Accreditation Tier'],
            ExpectedValidNullColumnsNotInError: ['crm.Organizations.ParentOrgID'],
        });
        expect(scorecard.PassedAllGates).toBe(true);
        expect(scorecard.KnownFactPrecision).toBe(1);
        expect(scorecard.ZeroPiiLeaks).toBe(true);

        // 9. Verify §6.3 Incremental Living Update (ΔQ): Steward approves a guess + legacy bridge snaps into Valley socket!
        const fy26Valley = result.ValleySocketsAndGuardrails.find((v) => v.Socket.PredictedCutoffDate === '2025-01-15')!;
        const afterBridge = await compiler.ApplyDelta(result, blindInput, {
            DeltaId: 'delta:connect-legacy',
            Kind: 'attach-legacy-bridge',
            BridgeResolution: {
                ValleySocketAtomId: fy26Valley.AtomId,
                ResolvingTableOrSystem: 'legacy_ams.OrderDetail',
                JoinPredicate: 'crm.Organizations.ID = legacy_ams.OrderDetail.MasterCustomerID',
                OverlapRatio: 1.0,
            },
        });
        // Waiting Valley socket is retired and replaced by a verified K era-handoff bridge!
        expect(afterBridge.AtomsById[fy26Valley.AtomId].RetiredByAtomId).toBeTruthy();
        expect(afterBridge.ValleySocketsAndGuardrails.some((v) => v.AtomId === fy26Valley.AtomId)).toBe(false);
        expect(
            Object.values(afterBridge.AtomsById).some(
                (a) => a.Track === 'K' && a.Category === 'era-handoff' && a.Statement.includes('legacy_ams.OrderDetail'),
            ),
        ).toBe(true);

        // 10. Steward approves a UK_local guess -> promotes to K & compounds into LearnedProceduralMotifs!
        const topGuess = afterBridge.SMECardsAndHypotheses[0];
        const afterApproval = await compiler.ApplyDelta(afterBridge, blindInput, {
            DeltaId: 'delta:approve-1',
            Kind: 'steward-approve-guess',
            TargetAtomId: topGuess.AtomId,
        });
        expect(afterApproval.AtomsById[topGuess.AtomId].Track).toBe('K');
        expect(afterApproval.AtomsById[topGuess.AtomId].IsFact).toBe(true);
        expect(afterApproval.LearnedProceduralMotifs.length).toBeGreaterThanOrEqual(1);

        // 11. Markdown report renders cleanly with zero PII
        const md = RenderCanonCompilerV2Report(afterApproval);
        expect(md).toContain('Track K — Proposed MJ Canon');
        expect(md).toContain('Track UK_valley');
        expect(md).not.toContain('admin@example-org.org');
    });

    it('automatically snaps cross-era Valley sockets into parent K when legacy schema is connected at compile time', async () => {
        const compiler = new CanonCompilerV2();
        const result = await compiler.Compile({
            OrganizationName: 'Association With Legacy',
            DatabaseDoc: buildMultiModuleEnterpriseDoc(true),
            ReportBenchmarks: [
                {
                    BenchmarkId: 'bm:fy26-renewals',
                    SourceTitle: 'FY26 Renewals Slide',
                    MetricName: 'FY26 July Renewals',
                    TargetTableHint: 'crm.Memberships',
                    TotalObserved: 424,
                    CandidateWorlds: [
                        {
                            WorldId: 'ren1',
                            Label: 'Modern only',
                            SqlPredicate: "CycleStartDate >= '2025-07-01'",
                            ClauseCount: 1,
                            EvaluatedTotal: 56,
                            UnfilteredUpperBound: 56,
                            EarliestDataDate: '2025-01-15',
                        },
                    ],
                },
            ],
        });

        // Cross-schema bridge between crm & legacy_ams snaps the FY26 deficit socket into parent K!
        const snappedEraK = Object.values(result.AtomsById).find(
            (a) => a.Track === 'K' && a.Category === 'era-handoff',
        );
        expect(snappedEraK).toBeDefined();
        expect(result.AtomsById['ukv:benchmark-deficit:bm-fy26-renewals']?.RetiredByAtomId).toBe(snappedEraK?.Id);
    });
});

describe('Step 9 v2 — Generalized 3-Layer AI Graph Refiner, Locked Aggregate Sandbox, & Structural Investigator', () => {
    it('blocks unsafe, non-aggregate, excluded-schema, and PII SQL probes in SafeAggregateSqlSandbox', () => {
        const privacy = { DataSharingLevel: 'schema-and-profiles' as const, KAnonymityFloor: 10, MaxEnumCardinality: 30 };

        expect(ValidateReadOnlyAggregateSql('DELETE FROM crm.Memberships', privacy).Allowed).toBe(false);
        expect(ValidateReadOnlyAggregateSql('SELECT * FROM crm.Memberships', privacy).Allowed).toBe(false);
        expect(ValidateReadOnlyAggregateSql('SELECT ID, Region FROM crm.Organizations', privacy).Allowed).toBe(false);
        expect(ValidateReadOnlyAggregateSql('SELECT COUNT(*) FROM __mj.Entity', privacy).Allowed).toBe(false);
        expect(ValidateReadOnlyAggregateSql('SELECT PrimaryEmail, COUNT(*) FROM crm.Organizations GROUP BY PrimaryEmail', privacy).Allowed).toBe(false);
        expect(ValidateReadOnlyAggregateSql('SELECT COUNT(*) FROM crm.Memberships; DROP TABLE crm.Memberships', privacy).Allowed).toBe(false);

        expect(
            ValidateReadOnlyAggregateSql(
                'SELECT Status, COUNT(*) AS cnt, AVG(TotalAmountUSD) AS avg_amt FROM crm.Invoices GROUP BY Status HAVING COUNT(*) >= 10',
                privacy,
            ).Allowed,
        ).toBe(true);

        // k-anonymity + PII scrubbing on aggregate result rows
        const sanitized = SanitizeAggregateResultRows(
            [
                { Code: 'INST', cnt: 7200, avg_amt: 2350 },
                { Code: 'TINY_VIP', cnt: 3, avg_amt: 9999 }, // < k=10 -> MUST be suppressed!
                { Code: 'admin@org.org', cnt: 50, avg_amt: 100 }, // email -> MUST be scrubbed!
            ],
            privacy,
        );
        expect(sanitized.SuppressedSmallBuckets).toBe(1);
        expect(sanitized.Rows).toHaveLength(2);
        expect(sanitized.Rows[1].Code).toBe('[REDACTED_EMAIL]');
    });

    it('runs AI Pattern-Recognition Graph Refiner + SQL Bridge Gate + AI Structural Investigator with zero hardcoded traps and strict §0 sanitization', async () => {
        const compiler = new CanonCompilerV2();

        const mockSandbox: SafeAggregateSqlExecutor = {
            Dialect: 'sqlserver',
            VerifyCandidateBridge: async (p) => {
                // Reject hallucinated bridge, verify real cross-era bridge!
                if (p.FromTable === 'crm.Organizations' && p.ToTable === 'legacy_ams.OrderDetail') {
                    return {
                        Verified: true,
                        ContainmentRatio: 0.99,
                        IsCurrentStateOnlyTrap: false,
                        SampledRows: 3200,
                        MatchedRows: 3168,
                        FanOutRatio: 2.5,
                    };
                }
                return {
                    Verified: false,
                    ContainmentRatio: 0.02,
                    IsCurrentStateOnlyTrap: false,
                    SampledRows: 1000,
                    MatchedRows: 20,
                    FanOutRatio: 1,
                };
            },
            ExecuteAggregateProbe: async (probe, privacy) => {
                const check = ValidateReadOnlyAggregateSql(probe.AggregateSql, privacy);
                if (!check.Allowed) {
                    return {
                        ProbeId: probe.ProbeId,
                        Executed: false,
                        RejectedReason: check.Reason,
                        RowCountReturned: 0,
                        SuppressedSmallBuckets: 0,
                        AggregateRows: [],
                        DurationMs: 1,
                    };
                }
                return {
                    ProbeId: probe.ProbeId,
                    Executed: true,
                    RowCountReturned: 2,
                    SuppressedSmallBuckets: 0,
                    AggregateRows: [
                        { Prefix: 'EDP', cnt: 1800, avg_dues: 450 },
                        { Prefix: 'INST', cnt: 7200, avg_dues: 2350 },
                    ],
                    DurationMs: 8,
                };
            },
        };

        const result = await compiler.Compile({
            OrganizationName: 'Generalized AI Test Assoc',
            DatabaseDoc: buildMultiModuleEnterpriseDoc(true),
            SqlSandbox: mockSandbox,
            GraphRefiner: async () => ({
                RefinedParts: [
                    {
                        Name: 'Membership & Directory',
                        RoleTag: 'membership',
                        Rationale: 'Core member lifecycle',
                        Tables: ['crm.Organizations', 'crm.Memberships'],
                        SpineTable: 'crm.Memberships',
                    },
                    {
                        Name: 'Billing & Revenue',
                        RoleTag: 'billing',
                        Rationale: 'Overlapping Organizations hub + invoices',
                        Tables: ['crm.Organizations', 'crm.Invoices', 'crm.InvoiceLineItems'], // Overlapping hub!
                        SpineTable: 'crm.Invoices',
                    },
                    {
                        Name: 'Legacy AMS Era',
                        RoleTag: 'legacy-era',
                        Rationale: 'Pre-cutover order archive',
                        Tables: ['legacy_ams.OrderDetail'],
                        SpineTable: 'legacy_ams.OrderDetail',
                    },
                ],
                CandidateBridges: [
                    {
                        FromTable: 'crm.Organizations',
                        FromColumn: 'ID',
                        ToTable: 'legacy_ams.OrderDetail',
                        ToColumn: 'MasterCustomerID',
                        RelationHint: 'era-handoff',
                        Rationale: 'Legacy customer identity bridge',
                    },
                    {
                        FromTable: 'crm.Events',
                        FromColumn: 'ID',
                        ToTable: 'crm.AwardsSubmissions',
                        ToColumn: 'ExternalOrgCode',
                        RelationHint: 'fk',
                        Rationale: 'Hallucinated bridge — must be rejected by SQL!',
                    },
                ],
            }),
            StructuralInvestigator: {
                ProposeProbes: async (ctx) =>
                    ctx.NodeLabel === 'Membership & Directory'
                        ? [
                              {
                                  ProbeId: 'p-edp-prefix',
                                  NotionTitle: 'Test code-prefix breakdown on Memberships',
                                  WhyInteresting: 'Check if distinct product prefixes carry distinct dues',
                                  TargetTable: 'crm.Memberships',
                                  TargetAttribute: 'MembershipTypeCode',
                                  AggregateSql:
                                      'SELECT LEFT(MembershipTypeCode, 3) AS Prefix, COUNT(*) AS cnt FROM crm.Memberships GROUP BY LEFT(MembershipTypeCode, 3) HAVING COUNT(*) >= 10',
                                  IntendedTrackIfConfirmed: 'UK_local',
                              },
                          ]
                        : [],
                SynthesizeFindings: async () => [
                    {
                        ProbeId: 'p-edp-prefix',
                        // Intentionally try Track='K' with IsDeterministicProof=false -> §0 MUST demote to UK_local!
                        Track: 'K',
                        Category: 'exploratory-guess',
                        Title: 'EDP_* appears to be a separate partner tier ($450 vs $2,350)',
                        Statement: 'Exclude EDP_* from institutional member counts unless explicitly requested.',
                        SqlPredicate: "MembershipTypeCode LIKE 'EDP_%'",
                        TargetTable: 'crm.Memberships',
                        TargetAttribute: 'MembershipTypeCode',
                        ImpactScore: 0.94,
                        SurpriseScore: 0.95,
                        WitnessSummary: '1,800 EDP rows average $450 vs 7,200 INST rows at $2,350',
                        IsDeterministicProof: false,
                    },
                ],
            },
        });

        // 1. Overlapping hub Organizations sits in BOTH Membership & Billing with ZERO rollup double-count!
        expect(result.SanitizationAudit.ZeroRollupDoubleCountVerified).toBe(true);
        expect(result.SanitizationAudit.ZeroFactContaminationVerified).toBe(true);

        // 2. Real legacy bridge verified in SQL -> K; hallucinated bridge rejected (absent!)
        expect(Object.keys(result.AtomsById).some((id) => id.includes('verified-bridge:crm-organizations'))).toBe(true);
        expect(Object.keys(result.AtomsById).some((id) => id.includes('verified-bridge') && id.includes('awards'))).toBe(false);

        // 3. §0 Sanitizer mechanically blocked AI guess from entering K and routed it cleanly to UK_local!
        expect(result.SanitizationAudit.BlockedDirectKPromotions).toBeGreaterThanOrEqual(1);
        const edpCard = result.SMECardsAndHypotheses.find((c) => c.Title.includes('EDP_*'));
        expect(edpCard).toBeDefined();
        expect(edpCard?.HypothesisSeed.IsFact).toBe(false);
    });
});
