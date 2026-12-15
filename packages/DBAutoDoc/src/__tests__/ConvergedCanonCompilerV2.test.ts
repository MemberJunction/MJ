import { describe, expect, it } from 'vitest';
import {
    AnalyzeContingencyInformation,
    ApplyQuotientReshapeDelta,
    BuildInfoMapQuotientGraph,
    ComputeUnivariateEntropyResidual,
    ConvergedCanonCompilerV2,
    DetectOrderedTemporalKinks,
    DistillLosslessCanonBundle,
    FormatInformationFieldPacket,
    GeneratorSetUnionRollup,
    IsExcludedFromCategoricalProfiling,
    NormalizeAndSanitizeFindings,
    SanitizeBucketLabel,
    ShouldTestNumericKeyPair,
    VerifyZeroPiiArtifact,
    type QuotientUnitInput,
    type Stage2CompiledFinding,
} from '../canon-compiler/index.js';

describe('Step 9 v2 Converged — Stage 1 InfoMap Quotient Graph (Q0-F)', () => {
    it('compresses a two-domain graph via InfoMap L(M), attaches docs via modality-centered embeddings, and rescues degree-0 orphans without hairballing', () => {
        const units: QuotientUnitInput[] = [
            // Domain A: Commerce
            {
                Id: 'tbl:sales.Order',
                Title: 'sales.Order',
                Modality: 'table',
                Source: 'sales',
                RowCount: 50000,
                KeyStems: ['orderid', 'customerid', 'invoiceid'],
                DeclaredFkTargets: ['tbl:sales.OrderLine', 'tbl:sales.Invoice'],
                Embedding: [0.9, 0.1, 0.0, 0.0],
            },
            {
                Id: 'tbl:sales.OrderLine',
                Title: 'sales.OrderLine',
                Modality: 'table',
                Source: 'sales',
                RowCount: 150000,
                KeyStems: ['orderlineid', 'orderid', 'productid'],
                DeclaredFkTargets: ['tbl:sales.Order'],
                Embedding: [0.88, 0.12, 0.0, 0.0],
            },
            {
                Id: 'tbl:sales.Invoice',
                Title: 'sales.Invoice',
                Modality: 'table',
                Source: 'sales',
                RowCount: 48000,
                KeyStems: ['invoiceid', 'orderid', 'paymentid'],
                DeclaredFkTargets: ['tbl:sales.Order'],
                Embedding: [0.85, 0.15, 0.0, 0.0],
            },
            // Domain B: Events
            {
                Id: 'tbl:evt.Conference',
                Title: 'evt.Conference',
                Modality: 'table',
                Source: 'evt',
                RowCount: 400,
                KeyStems: ['conferenceid', 'venueid', 'trackid'],
                DeclaredFkTargets: ['tbl:evt.Registration', 'tbl:evt.Session'],
                Embedding: [0.0, 0.0, 0.9, 0.1],
            },
            {
                Id: 'tbl:evt.Registration',
                Title: 'evt.Registration',
                Modality: 'table',
                Source: 'evt',
                RowCount: 18000,
                KeyStems: ['registrationid', 'conferenceid', 'attendeeid'],
                DeclaredFkTargets: ['tbl:evt.Conference'],
                Embedding: [0.0, 0.0, 0.87, 0.13],
            },
            {
                Id: 'tbl:evt.Session',
                Title: 'evt.Session',
                Modality: 'table',
                Source: 'evt',
                RowCount: 2500,
                KeyStems: ['sessionid', 'conferenceid', 'speakerid'],
                DeclaredFkTargets: ['tbl:evt.Conference'],
                Embedding: [0.0, 0.0, 0.85, 0.15],
            },
            // Degree-0 orphan rescued ONLY by empirical key overlap
            {
                Id: 'tbl:legacy.DuesHistory',
                Title: 'legacy.DuesHistory',
                Modality: 'table',
                Source: 'legacy',
                RowCount: 12000,
                KeyStems: ['unusual_legacy_col'],
                Embedding: [0.4, 0.4, 0.4, 0.4],
            },
            // Unstructured doc anchored via modality-centered embeddings
            {
                Id: 'doc:EventsPolicy',
                Title: 'Events Registration Policy',
                Modality: 'doc-section',
                Source: 'docs',
                KeyStems: [],
                Embedding: [0.1, 0.1, 0.95, 0.05],
            },
            {
                Id: 'doc:BillingPolicy',
                Title: 'Billing & Invoicing Policy',
                Modality: 'doc-section',
                Source: 'docs',
                KeyStems: [],
                Embedding: [0.95, 0.05, 0.1, 0.1],
            },
        ];

        const q0 = BuildInfoMapQuotientGraph(units, {
            EmpiricalRescueEdges: [
                {
                    FromUnitId: 'tbl:legacy.DuesHistory',
                    ToUnitId: 'tbl:sales.Invoice',
                    OverlapScore: 0.78,
                    Detail: 'legacy_inv_code -> invoiceid (94%)',
                },
                // Should NOT be added because both endpoints are already connected!
                {
                    FromUnitId: 'tbl:sales.Order',
                    ToUnitId: 'tbl:evt.Registration',
                    OverlapScore: 0.6,
                    Detail: 'noise-bridge-ignored-because-connected',
                },
            ],
        });

        expect(q0.Parts.length).toBe(2);
        expect(q0.CompressionPct).toBeGreaterThan(20);
        expect(q0.UnattachedUnitIds).toHaveLength(0);
        expect(q0.MaxDepth).toBe(1); // Parsimony: small parts do NOT over-split
        expect(q0.EdgeCounts['empirical-rescue']).toBe(1);

        const salesPart = q0.Parts.find((p) => p.UnitIds.includes('tbl:sales.Order'))!;
        const evtPart = q0.Parts.find((p) => p.UnitIds.includes('tbl:evt.Conference'))!;
        expect(salesPart.UnitIds).toContain('tbl:legacy.DuesHistory');
        expect(salesPart.UnitIds).toContain('doc:BillingPolicy');
        expect(evtPart.UnitIds).toContain('doc:EventsPolicy');

        // Verify Q0 -> Q1 Reshape evicts and reattaches cleanly
        const reshaped = ApplyQuotientReshapeDelta(q0, {
            EvictedUnits: [
                {
                    Unit: 'tbl:legacy.DuesHistory',
                    FromPartId: salesPart.Id,
                    Destination: 'OtherPart',
                    Reason: 'Empirical join proves it belongs to evtPart',
                },
            ],
            ReattachedUnits: [
                {
                    Unit: 'tbl:legacy.DuesHistory',
                    TargetPartId: evtPart.Id,
                    Evidence: '99% key containment verified',
                },
            ],
            RegimeSplitRecommendations: [],
        });
        expect(reshaped.AppliedEvictions).toBe(1);
        expect(reshaped.AppliedReattachments).toBe(1);
        expect(reshaped.ReshapedGraph.Parts.find((p) => p.Id === salesPart.Id)!.UnitIds).not.toContain('tbl:legacy.DuesHistory');
        expect(reshaped.ReshapedGraph.Parts.find((p) => p.Id === evtPart.Id)!.UnitIds).toContain('tbl:legacy.DuesHistory');
    });
});

describe('Step 9 v2 Converged — Stage 2A Shannon Information Field & Zero-PII Guards', () => {
    it('detects dead channels, sentinel mode collapse, and zero-mass numeric measures', () => {
        const dead = ComputeUnivariateEntropyResidual({
            Table: 'dbo.Members',
            Column: 'LegacyFlag',
            DataType: 'bit',
            TotalRows: 5000,
            NonNullRows: 5000,
            DistinctCount: 1,
            TopBuckets: [{ Label: '0', Count: 5000 }],
        });
        expect(dead?.AnomalyKind).toBe('dead-or-constant');
        expect(dead?.EntropyBits).toBe(0);

        const sentinel = ComputeUnivariateEntropyResidual({
            Table: 'dbo.Members',
            Column: 'JoinDate',
            DataType: 'datetime',
            TotalRows: 10000,
            NonNullRows: 10000,
            DistinctCount: 1400,
            TopBuckets: [
                { Label: '1992-06-15', Count: 4200 },
                { Label: '1976-01-01', Count: 2100 },
                { Label: '2024-07-01', Count: 45 },
            ],
        });
        expect(sentinel?.AnomalyKind).toBe('sentinel-mode-collapse');
        expect(sentinel?.PeakSurplus).toBeGreaterThan(0.4);

        const zeroMass = ComputeUnivariateEntropyResidual({
            Table: 'dbo.OrderLines',
            Column: 'Quantity',
            DataType: 'int',
            TotalRows: 4000,
            NonNullRows: 4000,
            DistinctCount: 15,
            TopBuckets: [
                { Label: '1', Count: 3100 },
                { Label: '0', Count: 528 },
                { Label: '2', Count: 240 },
            ],
        });
        expect(zeroMass?.AnomalyKind).toBe('zero-or-negative-mass');
    });

    it('detects migration spikes and future sentinel tails along ordered monthly series', () => {
        const kinks = DetectOrderedTemporalKinks({
            Table: 'dbo.Orders',
            Column: 'CreatedOn',
            CurrentYear: 2026,
            MonthlyCounts: [
                { Month: '2025-10', Count: 110 },
                { Month: '2025-11', Count: 120 },
                { Month: '2025-12', Count: 115 },
                { Month: '2026-01', Count: 130 },
                { Month: '2026-02', Count: 125 },
                { Month: '2026-07', Count: 25000 },
                { Month: '3036-01', Count: 18 },
            ],
        });
        const types = kinks.map((k) => k.KinkType);
        expect(types).toContain('migration-spike');
        expect(types).toContain('future-sentinel-tail');
    });

    it('detects asymmetric flag contradictions and enforces strict k>=10 PII suppression', () => {
        expect(IsExcludedFromCategoricalProfiling('EmailAddress')).toBe(true);
        expect(IsExcludedFromCategoricalProfiling('CreatedBy')).toBe(true);
        expect(IsExcludedFromCategoricalProfiling('MembershipTypeCode')).toBe(false);

        expect(SanitizeBucketLabel('alice@university.edu', 50, 10)).toBe('<redacted_pii>');
        expect(SanitizeBucketLabel('RareCode', 4, 10)).toBe('<suppressed_k10>');

        const sig = AnalyzeContingencyInformation({
            Scope: 'edge-survival',
            Table: 'dbo.Events',
            PredictorX: 'IsVirtual',
            TargetY: 'HasPhysicalVenue',
            Cells: [
                { X: '1', Y: '0', Count: 47 },
                { X: '0', Y: '1', Count: 60 },
                { X: '0', Y: '0', Count: 250 },
                // Small personal bucket < k=10 must be suppressed!
                { X: 'john.doe@personal.org', Y: '1', Count: 3 },
            ],
            KFloor: 10,
        });
        expect(sig).not.toBeNull();
        expect(sig!.Regime).toBe('asymmetric-flag-contradiction');
        expect(sig!.AsymmetricSpreadBits).toBeGreaterThan(0.6);
        expect(JSON.stringify(sig)).not.toContain('john.doe@personal.org');
    });
});

describe('Step 9 v2 Converged — Stage 2B/3 Mechanical Sanitizer, Generator-Set Union & Lossless Distiller', () => {
    it('demotes unverified K findings, performs Generator-Set Union + Emergent Cancellation, and rescues omitted Track-K rules losslessly', () => {
        const validProbes = new Set(['p1.S1.P1', 'p1.S1.P2', 'p2.S1.P1']);
        const { Findings: f1, Notes } = NormalizeAndSanitizeFindings(
            [
                {
                    Track: 'K',
                    Kind: 'business-rule',
                    Title: 'Canonical Member Type Filter',
                    Statement: 'Only institutional types with IncludeInBaseCount = 1 enter snapshots.',
                    SqlPredicateOrFormula: 'IncludeInBaseCount = 1',
                    ConcreteCodesOrSentinels: ['HED', 'SCHOOL', 'FED'],
                    WhyItMatters: 'Prevents inflated counts.',
                    SupportingProbeIds: ['p1.S1.P1', 'FABRICATED_PROBE'],
                    SupportingDocTitles: ['DataDefinitions.docx'],
                    TargetUnits: ['dbo.MembershipSnapshot'],
                    FalsificationCheckDone: 'Verified 100% of rows; excluded PARTNER_GOLD and INDIV_TIER.',
                },
                {
                    Track: 'K',
                    Kind: 'business-rule',
                    Title: 'Unverified Folklore Rule',
                    Statement: 'No SQL proof.',
                    WhyItMatters: 'Test demotion.',
                    SupportingProbeIds: ['NON_EXISTENT_PROBE'],
                    SupportingDocTitles: [],
                    TargetUnits: ['dbo.MembershipSnapshot'],
                },
                {
                    Track: 'UK_local',
                    Kind: 'policy-fork',
                    Title: 'Unbacked Subtype C',
                    Statement: '55 rows with Type = C have no local child table.',
                    WhyItMatters: 'Could be missing entity.',
                    SupportingProbeIds: ['p1.S1.P2'],
                    SupportingDocTitles: [],
                    TargetUnits: ['dbo.Customer'],
                    QuestionForHuman: 'What table backs Type = C?',
                },
            ],
            validProbes,
            'q0.p1',
            'Membership',
            1,
        );

        expect(Notes.some((n) => n.includes('DEMOTED K->UK_local'))).toBe(true);
        const demoted = f1.find((f) => f.Title === 'Unverified Folklore Rule')!;
        expect(demoted.Track).toBe('UK_local');
        const verified = f1.find((f) => f.Title === 'Canonical Member Type Filter')!;
        expect(verified.SupportingProbeIds).toEqual(['p1.S1.P1']);

        // Duplicate generator from overlapping Part 2 + second K rule omitted by Stage 3 LLM
        const extraFindings: Stage2CompiledFinding[] = [
            {
                ...verified,
                PartId: 'q0.p2',
                SupportingProbeIds: ['p2.S1.P1'],
                ConcreteCodesOrSentinels: ['HED', 'NPO'],
            },
            {
                Track: 'K',
                Kind: 'business-rule',
                Title: 'Virtual Event Venue Exclusion',
                Statement: 'Virtual events (IsVirtual = 1) never attach physical venues.',
                SqlPredicateOrFormula: 'IsVirtual = 1',
                ConcreteCodesOrSentinels: ['ISVIRTUAL=1'],
                WhyItMatters: 'Prevents broken venue joins.',
                SupportingProbeIds: ['p1.S1.P2'],
                SupportingDocTitles: [],
                TargetUnits: ['dbo.MembershipSnapshot'],
                FalsificationCheckDone: 'Verified 0/47 virtual rows have physical venue rows.',
                PartId: 'q0.p1',
                PartLabel: 'Membership',
                Sweep: 1,
            },
        ];

        const rollup = GeneratorSetUnionRollup(
            [...f1, ...extraFindings],
            [
                {
                    ChildUkTitle: 'Unbacked Subtype C',
                    ResolvedByPart: 'q0.p4',
                    ResolutionEvidence: 'Resolved 1:1 via dbo.Committee (55 rows).',
                },
            ],
        );

        expect(rollup.MergedDuplicatesCount).toBe(1);
        expect(rollup.CancelledCount).toBe(1);
        expect(rollup.ActiveFindings.some((f) => f.Title === 'Unbacked Subtype C')).toBe(false);

        const mergedCanon = rollup.ActiveFindings.find((f) => f.Title === 'Canonical Member Type Filter')!;
        expect(mergedCanon.SupportingProbeIds).toEqual(['p1.S1.P1', 'p2.S1.P1']);
        expect(mergedCanon.ConcreteCodesOrSentinels).toEqual(['HED', 'SCHOOL', 'FED', 'NPO']);

        // Stage 3 Lossless Distillation: LLM only cites K1 and forgets K2 -> Coverage Safety Net MUST rescue K2!
        const bundle = DistillLosslessCanonBundle({
            Stage2: {
                DatabaseName: 'TestOrgDB',
                OrganizationName: 'TestOrg',
                SweepsRun: 1,
                TotalProbesAttempted: 10,
                TotalProbesSucceeded: 9,
                OrgExecutiveSummary: 'Test org summary.',
                InducedInvariantsV: [],
                EmergentCancellations: [
                    {
                        ChildUkTitle: 'Unbacked Subtype C',
                        ResolvedByPart: 'q0.p4',
                        ResolutionEvidence: 'Resolved via dbo.Committee.',
                    },
                ],
                SystemicErrorRollups: [],
                GraphReshapeDelta: { ReattachedUnits: [], EvictedUnits: [], RegimeSplitRecommendations: [] },
                Findings: rollup.ActiveFindings,
                Edges: [],
                SanitizerNotes: Notes,
            },
            LlmGrouping: {
                OrganizationOverview: 'Executive overview.',
                CanonDomains: ['Membership'],
                DroppedPlumbingIds: [],
                ProposedConcepts: [
                    {
                        ConceptName: 'Institutional Membership Base',
                        Domain: 'Membership',
                        PlainEnglishDefinition: 'Official institutional member universe.',
                        OperationalGuidance: 'Filter to IncludeInBaseCount = 1.',
                        AbsorbedGeneratorIds: ['K1'],
                        RelatedTables: ['dbo.MembershipSnapshot'],
                        Confidence: 0.95,
                    },
                ],
                ProposedEdges: [],
                BusinessUnknownsUKLocal: [],
                MissingWorldsUKValley: [],
                DataHygieneTrackE: [],
            },
            TablesScanned: 10,
            DocsScanned: 1,
            MergedDuplicatesCount: rollup.MergedDuplicatesCount,
            EmergentCancellationsCount: rollup.CancelledCount,
        });

        expect(bundle.compilationMetrics.stage3RescuedKGenerators).toBe(1);
        expect(bundle.compilationMetrics.zeroPiiVerified).toBe(true);
        const serialized = JSON.stringify(bundle);
        // Both K1's FalsificationCheckDone (VerificationReceipt) AND K2 (rescued!) MUST survive losslessly!
        expect(serialized).toContain('PARTNER_GOLD');
        expect(serialized).toContain('ISVIRTUAL=1');
        expect(VerifyZeroPiiArtifact('contact person.name@acme.com or 123-45-6789').Passed).toBe(false);
        expect(VerifyZeroPiiArtifact(serialized).Passed).toBe(true);
    });

    it('runs ConvergedCanonCompilerV2 end-to-end across Stage 1 -> Stage 2B -> Root Mendeleev -> Q0->Q1 Reshape -> Lossless Stage 3', async () => {
        const compiler = new ConvergedCanonCompilerV2();
        const out = await compiler.Compile({
            DatabaseName: 'MiniOrgDB',
            OrganizationName: 'MiniOrg',
            NowIso: '2026-12-15T00:00:00.000Z',
            Units: [
                { Id: 'tbl:dbo.Customer', Title: 'dbo.Customer', Modality: 'table', Source: 'dbo', RowCount: 500, KeyStems: ['customerid'], DeclaredFkTargets: ['tbl:dbo.Order'] },
                { Id: 'tbl:dbo.Order', Title: 'dbo.Order', Modality: 'table', Source: 'dbo', RowCount: 2000, KeyStems: ['orderid', 'customerid'], DeclaredFkTargets: ['tbl:dbo.Customer'] },
            ],
            Transport: {
                InvestigatePart: async (inp) => ({
                    PartId: inp.Part.Id,
                    PartLabel: inp.Part.Label,
                    ExecutiveSummary: 'Verified Customer -> Order spine.',
                    ExecutedProbeIds: [`${inp.Part.Id}.S1.P1`],
                    ProbesAttempted: 1,
                    Edges: [{ EdgeType: 'Related To', From: 'dbo.Order', To: 'dbo.Customer', Rationale: '100% FK match' }],
                    Findings: [
                        {
                            Track: 'K',
                            Kind: 'base-concept',
                            Title: 'Order-to-Customer Spine',
                            Statement: 'Every Order links 100% to a Customer record.',
                            SqlPredicateOrFormula: 'Order.CustomerId = Customer.Id',
                            WhyItMatters: 'Core revenue join.',
                            SupportingProbeIds: [`${inp.Part.Id}.S1.P1`],
                            SupportingDocTitles: [],
                            TargetUnits: ['dbo.Order', 'dbo.Customer'],
                            FalsificationCheckDone: 'Verified 0 orphan orders across 2,000 rows.',
                        },
                    ],
                }),
                RunRootMendeleevPass: async () => ({
                    OrgExecutiveSummary: 'Cohesive 2-table commerce model.',
                    Findings: [],
                    CrossPartEdges: [],
                    ExecutedProbeIds: [],
                    ProbesAttempted: 0,
                    InducedInvariantsV: [{ PatternName: 'Strict FK Referential Integrity', Description: '0% orphans', ObservedInParts: ['q0.p1'] }],
                    EmergentCancellations: [],
                    SystemicErrorRollups: [],
                    GraphReshapeDelta: { ReattachedUnits: [], EvictedUnits: [], RegimeSplitRecommendations: [] },
                    DownwardTickets: [{ TargetPartId: 'q0.p1', EmptySlotFromV: 'Ignored on tiny org', Question: 'Skip', ContextFromSiblings: '' }],
                }),
                DistillBusinessCanon: async () => ({
                    OrganizationOverview: 'Clean 2-table commerce model.',
                    CanonDomains: ['Commerce'],
                    DroppedPlumbingIds: [],
                    ProposedConcepts: [
                        {
                            ConceptName: 'Customer Order Spine',
                            Domain: 'Commerce',
                            PlainEnglishDefinition: 'Every order belongs to a verified customer.',
                            OperationalGuidance: 'Join Order.CustomerId to Customer.Id.',
                            AbsorbedGeneratorIds: ['K1'],
                            RelatedTables: ['dbo.Order', 'dbo.Customer'],
                            Confidence: 0.96,
                        },
                    ],
                    ProposedEdges: [
                        { EdgeType: 'Related To', FromLabel: 'dbo.Order', ToLabel: 'dbo.Customer', PlainEnglishRationale: '100% FK match', SupportingProbeIds: ['q0.p1.S1.P1'] },
                        // Self-loop A -> A must be mechanically dropped!
                        { EdgeType: 'Preferred Over', FromLabel: 'dbo.Order', ToLabel: 'dbo.Order', PlainEnglishRationale: 'Invalid self-loop', SupportingProbeIds: ['q0.p1.S1.P1'] },
                    ],
                    BusinessUnknownsUKLocal: [],
                    MissingWorldsUKValley: [],
                    DataHygieneTrackE: [],
                }),
            },
        });

        expect(out.Stage2.SweepsRun).toBe(1); // Tiny 1-part org naturally skips Sweep 2!
        expect(out.Bundle.proposedConcepts).toHaveLength(1);
        expect(out.Bundle.proposedEdges).toHaveLength(1); // Self-loop dropped!
        expect(out.Bundle.proposedConcepts[0].verifiedSubRules[0].VerificationReceipt).toContain('0 orphan orders');
        expect(out.Bundle.compilationMetrics.zeroPiiVerified).toBe(true);
    });

    it('retires intra-DB OtherPart partition evictions out of UK_valley while preserving true missing worlds and enforces non-empty questionForSME', () => {
        const bundle = DistillLosslessCanonBundle({
            Stage2: {
                DatabaseName: 'EnterpriseDB',
                OrganizationName: 'Enterprise',
                SweepsRun: 1,
                TotalProbesAttempted: 5,
                TotalProbesSucceeded: 5,
                OrgExecutiveSummary: 'Summary.',
                InducedInvariantsV: [],
                EmergentCancellations: [],
                SystemicErrorRollups: [],
                GraphReshapeDelta: {
                    EvictedUnits: [
                        {
                            Unit: 'dbo.SHOPPING_SESSION',
                            FromPartId: 'q0.p9',
                            Destination: 'OtherPart',
                            Reason: 'Belongs in Commerce Catalog (q0.p1).',
                        },
                    ],
                    ReattachedUnits: [
                        {
                            Unit: 'dbo.SHOPPING_SESSION',
                            TargetPartId: 'q0.p1',
                            Evidence: '100% FK match to SHOPPING_EVENT.',
                        },
                    ],
                    RegimeSplitRecommendations: [],
                },
                Findings: [
                    {
                        Track: 'UK_valley',
                        Kind: 'missing-world',
                        Title: 'Misplaced Shopping Session Fragment',
                        Statement: 'SHOPPING_SESSION belongs in q0.p1, not q0.p9.',
                        WhyItMatters: 'Partition alignment.',
                        SupportingProbeIds: [],
                        SupportingDocTitles: [],
                        TargetUnits: ['dbo.SHOPPING_SESSION'],
                        EvictUnitFromPart: 'dbo.SHOPPING_SESSION',
                    },
                    {
                        Track: 'UK_valley',
                        Kind: 'missing-world',
                        Title: 'Missing World: External Support Helpdesk',
                        Statement: 'Support ticket docs have zero backing tables in database.',
                        WhyItMatters: 'Prevents hallucinated support counts.',
                        SupportingProbeIds: [],
                        SupportingDocTitles: ['HelpdeskDictionary.pdf'],
                        TargetUnits: ['HelpdeskDictionary.pdf'],
                    },
                    {
                        Track: 'UK_local',
                        Kind: 'policy-fork',
                        Title: 'Closed Multi-Currency Policy',
                        Statement: 'Two currency rates exist without documented precedence.',
                        WhyItMatters: 'Affects revenue totals.',
                        SupportingProbeIds: ['p1.S1.P1'],
                        SupportingDocTitles: [],
                        TargetUnits: ['dbo.ExchangeRate'],
                        QuestionForHuman: 'None',
                    },
                ],
                Edges: [],
                SanitizerNotes: [],
            },
            LlmGrouping: {
                BusinessUnknownsUKLocal: [
                    {
                        Title: 'Closed Multi-Currency Policy',
                        PlainEnglishTension: 'Two currency rates exist.',
                        QuestionForSME: 'None',
                        ImpactIfWrong: 'Revenue drift.',
                        AbsorbedGeneratorIds: ['U1'],
                    },
                ],
                MissingWorldsUKValley: [
                    {
                        Title: 'Partition Alignment: Shopping Session',
                        PlainEnglishGap: 'Misplaced in wrong part.',
                        RuntimeFenceForSkip: 'Relocate to q0.p1.',
                        OnboardingRequest: 'None.',
                        EvictedUnit: 'dbo.SHOPPING_SESSION',
                        AbsorbedGeneratorIds: ['V1'],
                    },
                    {
                        Title: 'Missing World: External Support Helpdesk',
                        PlainEnglishGap: 'Zero helpdesk tables exist.',
                        RuntimeFenceForSkip: 'Disclose helpdesk system is absent.',
                        OnboardingRequest: 'Connect external helpdesk warehouse.',
                        AbsorbedGeneratorIds: ['V2'],
                    },
                ],
            },
            TablesScanned: 20,
            DocsScanned: 2,
        });

        // Intra-DB OtherPart eviction retired cleanly; true absent external world preserved!
        expect(bundle.compilationMetrics.retiredPartitionRelocationsFromUKValley).toBe(1);
        expect(bundle.missingExternalWorldsUKValley).toHaveLength(1);
        expect(bundle.missingExternalWorldsUKValley[0].title).toContain('External Support Helpdesk');
        // "None" replaced by a valid SME question!
        expect(bundle.openBusinessDecisionsUKLocal).toHaveLength(1);
        expect(bundle.openBusinessDecisionsUKLocal[0].questionForSME).not.toBe('None');
        expect(bundle.openBusinessDecisionsUKLocal[0].questionForSME.length).toBeGreaterThan(20);
    });

    it('guards against sequential integer PK collisions and formats compact Information Field packets', () => {
        expect(ShouldTestNumericKeyPair('VehicleID', 'LossControlSurveyID', 20, 20)).toBe(false);
        expect(ShouldTestNumericKeyPair('ID', 'ID', 100, 100)).toBe(false);
        expect(ShouldTestNumericKeyPair('ClaimID', 'ClaimID', 10, 10)).toBe(true);
        expect(ShouldTestNumericKeyPair('ParentOrderId', 'OrderId', 50, 50)).toBe(true);

        const packet = FormatInformationFieldPacket({
            PartId: 'q0.p1',
            PartLabel: 'Claims',
            Tables: ['clm.Claim'],
            DeadOrConstantByTable: { 'clm.Claim': ['UnusedCol(100% null)'] },
            UnivariateSurprises: [],
            TemporalKinks: [],
            VerifiedEdges: [{ FromTable: 'clm.Claim', FromCol: 'PolicyID', ToTable: 'pol.Policy', ToCol: 'PolicyID', FromRows: 100, MatchedFromRows: 100, SurvivalRate: 1 }],
            FunctionalSignals: [],
        });
        expect(packet).toBeDefined();
        expect((packet!.VerifiedEdges as string[])[0]).toContain('100.0%');
    });
});
