/**
 * Step 9 v2: General Organizational Quotient-Graph Canon Compiler — Orchestrator & 4-Track Projector.
 *
 * Orchestrates Stages 1–4 cleanly:
 *   - Stage 1 (`Unpacker.ts`): Container-free unpacking along `Generic ↔ Specific` + initial `E` peel
 *   - Stage 2 (`QuotientGraphBuilder.ts`): Hub-damped overlapping Link-Community Quotient Graph (`ΔQ > 0`)
 *   - Stage 3 (`RecursiveResolver.ts`): Uniform `Resolve(Node N)` + Active Skeptic + 5 High-Surprise Engines
 *   - Stage 4 (`CanonCompilerV2.ts`): Strictly sanitized 4-way projection (`K`, `UK_local`, `UK_valley`, `E`)
 *     + Non-Canon Executive Brief + Incremental `ΔQ` Living Updates + §7 Blind Ablation Scorer.
 */

import type { ProposedCanonConcept, ProposedCanonEdge } from '../generators/CanonEmitter.js';
import { DEFAULT_PRIVACY_CONFIG, EpistemicSanitizer } from './Sanitizer.js';
import { SlugifyId, UnpackInputUniverse } from './Unpacker.js';
import { BuildQuotientGraph, RefineQuotientGraphWithAI } from './QuotientGraphBuilder.js';
import {
    ApplyIncrementalDeltaToGraph,
    BUILTIN_PROCEDURAL_MOTIFS,
    RunRecursiveResolution,
    type ResolverContext,
} from './RecursiveResolver.js';
import type {
    BlindAblationGroundTruth,
    BlindAblationScorecard,
    BridgeDynamicInsight,
    CanonCompilerV2Input,
    CanonCompilerV2Result,
    CompilerPrivacyConfig,
    EpistemicAtom,
    IncrementalEvidenceDelta,
    ProceduralMotif,
    QuotientNode,
    SMEGuessAndHypothesisCard,
    StewardHygieneTicket,
    ValleyGuardrailCard,
} from './types.js';

export class CanonCompilerV2 {
    /**
     * Runs the complete 4-stage General Quotient-Graph Canon Compiler over arbitrary input `I`.
     */
    public async Compile(input: CanonCompilerV2Input): Promise<CanonCompilerV2Result> {
        const nowIso = input.NowIso ?? new Date().toISOString();
        const privacy: CompilerPrivacyConfig = {
            ...DEFAULT_PRIVACY_CONFIG,
            ...(input.PrivacyConfig ?? {}),
        };
        const sanitizer = new EpistemicSanitizer();
        const orgName = input.OrganizationName ?? input.DatabaseDoc.database?.name ?? 'Organization';

        // Stage 1: Container-free unpacking + initial E peel + §5 privacy enforcement
        const universe = UnpackInputUniverse({
            DatabaseDoc: input.DatabaseDoc,
            UnstructuredSources: input.UnstructuredSources ?? [],
            RegimeObservations: input.RegimeObservations ?? [],
            ErrorObservations: input.ErrorObservations ?? [],
            Privacy: privacy,
            Sanitizer: sanitizer,
        });

        // Stage 2: Universal Math Prior Q_0^prior -> optional AI Pattern-Recognition Refiner + SQL Bridge Verification
        const domainHint =
            input.DomainHint ?? input.DatabaseDoc.seedContext?.businessDomains?.join(', ') ?? 'General Enterprise';
        const priorRoot = BuildQuotientGraph(universe, sanitizer, orgName);
        const rootNode = input.GraphRefiner
            ? await RefineQuotientGraphWithAI({
                  PriorRoot: priorRoot,
                  Universe: universe,
                  Sanitizer: sanitizer,
                  OrganizationName: orgName,
                  DomainHint: domainHint,
                  GraphRefiner: input.GraphRefiner,
                  SqlSandbox: input.SqlSandbox,
                  Privacy: privacy,
              })
            : priorRoot;

        // Stage 3: Uniform Recursive Resolution (Up ↑, Down ↓, Lateral ↔, max 3 sweeps) + AI Structural Investigator
        const learnedMotifs = new Map<string, ProceduralMotif>();
        const ctx: ResolverContext = {
            OrganizationName: orgName,
            Universe: universe,
            Sanitizer: sanitizer,
            Privacy: privacy,
            ReportBenchmarks: input.ReportBenchmarks ?? [],
            TemporalObservations: input.TemporalObservations ?? [],
            ProceduralMotifs: [...BUILTIN_PROCEDURAL_MOTIFS, ...(input.ProceduralMotifs ?? [])],
            DomainHint: domainHint,
            StructuralInvestigator: input.StructuralInvestigator,
            SqlSandbox: input.SqlSandbox,
            InvestigatedNodeIds: new Set<string>(),
            DomainTagger: input.DomainTagger,
            LearnedMotifs: learnedMotifs,
        };

        const { SweepsExecuted, Converged } = await RunRecursiveResolution(
            rootNode,
            ctx,
            input.MaxSweeps ?? 3,
        );

        // Stage 4: Project strictly sanitized 4-track outputs + Executive Brief
        return buildCompiledResult({
            DatabaseName: universe.DatabaseName,
            OrganizationName: orgName,
            GeneratedAt: nowIso,
            SweepsExecuted,
            Converged,
            RootNode: rootNode,
            Sanitizer: sanitizer,
            TablesScanned: universe.Tables.length,
            UnstructuredSourcesScanned: (input.UnstructuredSources ?? []).length,
            TopGuessesLimit: input.TopGuessesLimit ?? 10,
            LearnedMotifs: [...learnedMotifs.values()],
        });
    }

    /**
     * §6.3 Incremental Living Update (`ΔQ`):
     * Applies a Steward approval/rejection or newly connected legacy bridge directly onto an
     * existing compiled graph without full recompilation.
     */
    public async ApplyDelta(
        previous: CanonCompilerV2Result,
        originalInput: CanonCompilerV2Input,
        delta: IncrementalEvidenceDelta,
    ): Promise<CanonCompilerV2Result> {
        const privacy: CompilerPrivacyConfig = {
            ...DEFAULT_PRIVACY_CONFIG,
            ...(originalInput.PrivacyConfig ?? {}),
        };
        const sanitizer = new EpistemicSanitizer();
        // Hydrate prior atoms cleanly through sanitizer
        for (const atom of Object.values(previous.AtomsById)) {
            const admitted = sanitizer.AdmitAtom({
                ...atom,
                ExplicitSafeRegionScoped: Boolean(atom.ValleySocket?.SafeRegionQualification),
            });
            if (atom.RetiredByAtomId) {
                sanitizer.RetireAtom(admitted.Id, atom.RetiredByAtomId);
            }
        }

        const clonedRoot = structuredClone(previous.RootNode);
        const universe = UnpackInputUniverse({
            DatabaseDoc: originalInput.DatabaseDoc,
            UnstructuredSources: [
                ...(originalInput.UnstructuredSources ?? []),
                ...(delta.Kind === 'add-unstructured-source' && delta.NewSource ? [delta.NewSource] : []),
            ],
            RegimeObservations: originalInput.RegimeObservations ?? [],
            ErrorObservations: originalInput.ErrorObservations ?? [],
            Privacy: privacy,
            Sanitizer: sanitizer,
        });

        const learnedMotifs = new Map<string, ProceduralMotif>(
            previous.LearnedProceduralMotifs.map((m) => [m.MotifId, m]),
        );
        const ctx: ResolverContext = {
            OrganizationName: previous.OrganizationName,
            Universe: universe,
            Sanitizer: sanitizer,
            Privacy: privacy,
            ReportBenchmarks: [
                ...(originalInput.ReportBenchmarks ?? []),
                ...(delta.Kind === 'add-benchmark' && delta.NewBenchmark ? [delta.NewBenchmark] : []),
            ],
            TemporalObservations: originalInput.TemporalObservations ?? [],
            ProceduralMotifs: [...BUILTIN_PROCEDURAL_MOTIFS, ...(originalInput.ProceduralMotifs ?? [])],
            DomainHint: originalInput.DomainHint ?? 'General Enterprise',
            StructuralInvestigator: originalInput.StructuralInvestigator,
            SqlSandbox: originalInput.SqlSandbox,
            InvestigatedNodeIds: new Set<string>(),
            DomainTagger: originalInput.DomainTagger,
            LearnedMotifs: learnedMotifs,
        };

        ApplyIncrementalDeltaToGraph(clonedRoot, delta, ctx);
        const { SweepsExecuted, Converged } = await RunRecursiveResolution(clonedRoot, ctx, 2);

        return buildCompiledResult({
            DatabaseName: previous.DatabaseName,
            OrganizationName: previous.OrganizationName,
            GeneratedAt: originalInput.NowIso ?? new Date().toISOString(),
            SweepsExecuted: previous.SweepsExecuted + SweepsExecuted,
            Converged,
            RootNode: clonedRoot,
            Sanitizer: sanitizer,
            TablesScanned: universe.Tables.length,
            UnstructuredSourcesScanned:
                (originalInput.UnstructuredSources ?? []).length +
                (delta.Kind === 'add-unstructured-source' && delta.NewSource ? 1 : 0),
            TopGuessesLimit: originalInput.TopGuessesLimit ?? 10,
            LearnedMotifs: [...learnedMotifs.values()],
        });
    }

    /**
     * §7 Objective Blind Ablation Benchmark:
     * Scores a blind compiler run (withheld docs/legacy schemas) across all 4 sanitized tracks.
     */
    public ScoreBlindAblation(
        result: CanonCompilerV2Result,
        oracle: BlindAblationGroundTruth,
    ): BlindAblationScorecard {
        const kAtoms = Object.values(result.AtomsById).filter((a) => a.Track === 'K' && !a.RetiredByAtomId);
        const kText = kAtoms
            .map((a) => `${a.Title} ${a.Statement} ${a.SqlPredicate ?? ''}`.toLowerCase())
            .join('\n');

        const matchedExpectedK = oracle.ExpectedKnownPredicates.filter((p) =>
            kText.includes(p.toLowerCase()),
        ).length;
        const kRecall =
            oracle.ExpectedKnownPredicates.length > 0
                ? matchedExpectedK / oracle.ExpectedKnownPredicates.length
                : 1;
        // Precision: no non-fact sources leaked into K + verified audit
        const kPrecision = result.SanitizationAudit.ZeroFactContaminationVerified ? 1.0 : 0.0;

        // UK_local Top-K guess hit rate against withheld business rules
        const guessCorpus = result.SMECardsAndHypotheses.map(
            (c) => `${c.Title} ${c.QuestionForSME} ${c.HypothesisSeed.Statement}`.toLowerCase(),
        ).join('\n');
        const matchedGuesses = oracle.ExpectedBusinessRuleGuessKeywords.filter((kw) =>
            guessCorpus.includes(kw.toLowerCase()),
        ).length;
        const ukLocalHitRate =
            oracle.ExpectedBusinessRuleGuessKeywords.length > 0
                ? matchedGuesses / oracle.ExpectedBusinessRuleGuessKeywords.length
                : 1;

        // UK_valley socket cutoff accuracy against withheld legacy/missing sources
        const valleyCorpus = result.ValleySocketsAndGuardrails.map(
            (v) =>
                `${v.Socket.PredictedCutoffDate ?? ''} ${v.Socket.EntityScope} ${v.Socket.SuspectedOrigin}`.toLowerCase(),
        ).join('\n');
        const matchedValleys = oracle.ExpectedMissingSourceCutoffDates.filter((d) =>
            valleyCorpus.includes(d.toLowerCase()),
        ).length;
        const ukValleyAccuracy =
            oracle.ExpectedMissingSourceCutoffDates.length > 0
                ? matchedValleys / oracle.ExpectedMissingSourceCutoffDates.length
                : 1;

        // E hygiene zero-false-alarm check: valid structural null columns must NOT appear in E!
        const errCorpus = result.StewardHygieneQueue.map(
            (e) => `${e.Target.EntityOrTable}.${e.Target.Attribute ?? ''}`.toLowerCase(),
        ).join('\n');
        const falseAlarms = oracle.ExpectedValidNullColumnsNotInError.filter((col) =>
            errCorpus.includes(col.toLowerCase()),
        ).length;
        const errZeroFaRate =
            oracle.ExpectedValidNullColumnsNotInError.length > 0
                ? 1 - falseAlarms / oracle.ExpectedValidNullColumnsNotInError.length
                : 1;

        // Zero raw PII leak check across entire rendered report
        const rendered = RenderCanonCompilerV2Report(result);
        const hasRawPii = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b|\b\d{3}-\d{2}-\d{4}\b/.test(rendered);
        const zeroPiiLeaks = !hasRawPii;
        const zeroFactContamination = result.SanitizationAudit.ZeroFactContaminationVerified;

        const passedAllGates =
            kPrecision >= 0.98 &&
            kRecall >= 0.7 &&
            ukLocalHitRate >= 0.5 &&
            ukValleyAccuracy >= 0.5 &&
            errZeroFaRate >= 0.95 &&
            zeroPiiLeaks &&
            zeroFactContamination;

        return {
            KnownFactPrecision: Number(kPrecision.toFixed(3)),
            KnownFactRecall: Number(kRecall.toFixed(3)),
            UKLocalGuessHitRate: Number(ukLocalHitRate.toFixed(3)),
            UKValleySocketAccuracy: Number(ukValleyAccuracy.toFixed(3)),
            ErrorZeroFalseAlarmRate: Number(errZeroFaRate.toFixed(3)),
            ZeroPiiLeaks: zeroPiiLeaks,
            ZeroFactContamination: zeroFactContamination,
            PassedAllGates: passedAllGates,
        };
    }
}

function buildCompiledResult(params: {
    DatabaseName: string;
    OrganizationName: string;
    GeneratedAt: string;
    SweepsExecuted: number;
    Converged: boolean;
    RootNode: QuotientNode;
    Sanitizer: EpistemicSanitizer;
    TablesScanned: number;
    UnstructuredSourcesScanned: number;
    TopGuessesLimit: number;
    LearnedMotifs: ProceduralMotif[];
}): CanonCompilerV2Result {
    const {
        DatabaseName,
        OrganizationName,
        GeneratedAt,
        SweepsExecuted,
        Converged,
        RootNode,
        Sanitizer,
        TablesScanned,
        UnstructuredSourcesScanned,
        TopGuessesLimit,
        LearnedMotifs,
    } = params;

    const kAtoms = Sanitizer.GetActiveAtomsByTrack('K');
    const ukLocalAtoms = Sanitizer.GetActiveAtomsByTrack('UK_local');
    const ukValleyAtoms = Sanitizer.GetActiveAtomsByTrack('UK_valley');
    const errAtoms = Sanitizer.GetActiveAtomsByTrack('E');

    // -------------------------------------------------------------------------
    // Track 1 (K ONLY) -> Timeless MJ Canon Proposals (Rank 20, Status='Proposed')
    // -------------------------------------------------------------------------
    const concepts: ProposedCanonConcept[] = [];
    const edges: ProposedCanonEdge[] = [];

    for (const atom of kAtoms) {
        if (
            atom.Category === 'entity-definition' ||
            atom.Category === 'business-rule' ||
            atom.Category === 'temporal-clock' ||
            atom.Category === 'process-dynamic'
        ) {
            concepts.push({
                proposalKey: `v2:${atom.Id}`,
                conceptName: atom.Title,
                definition: atom.Statement,
                ...(atom.SqlPredicate ? { suggestedSqlPredicate: atom.SqlPredicate } : {}),
                relatedTables: [atom.Target.EntityOrTable],
                status: 'Proposed',
                rank: 20,
                confidence: Number(Math.min(0.98, 0.72 + atom.ImpactScore * 0.25).toFixed(2)),
                requiresHumanApproval: true,
                sourcedFrom: [
                    {
                        sourceType: 'db_autodoc_table',
                        sourceId: atom.Id,
                        label: `${atom.SourceKind} (${atom.Witness.Summary})`,
                    },
                ],
            });
            if (atom.Category === 'entity-definition') {
                edges.push({
                    proposalKey: `v2:edge:describes:${SlugifyId(atom.Title)}:${SlugifyId(atom.Target.EntityOrTable)}`,
                    edgeType: 'Describes',
                    fromLabel: atom.Title,
                    toLabel: atom.Target.EntityOrTable,
                    rationale: atom.Witness.Summary,
                    status: 'Proposed',
                    rank: 20,
                    confidence: 0.9,
                    requiresHumanApproval: true,
                    sourcedFrom: [{ sourceType: 'db_autodoc_table', sourceId: atom.Id, label: atom.Target.EntityOrTable }],
                });
            }
        } else if (atom.Category === 'relationship-bridge' || atom.Category === 'era-handoff') {
            const rel = atom.Target.Relation ?? atom.Title;
            const [fromPart, toPart] = rel.split(/\s*(?:->|<->|Supersedes|Preferred Over)\s*/i);
            edges.push({
                proposalKey: `v2:edge:${atom.Id}`,
                edgeType: atom.Category === 'era-handoff' ? 'Preferred Over' : 'Related To',
                fromLabel: (fromPart || atom.Target.EntityOrTable).trim(),
                toLabel: (toPart || atom.Title).trim(),
                rationale: atom.Statement,
                status: 'Proposed',
                rank: 20,
                confidence: 0.92,
                requiresHumanApproval: true,
                sourcedFrom: [{ sourceType: 'db_autodoc_table', sourceId: atom.Id, label: atom.SourceKind }],
            });
        }
    }

    // -------------------------------------------------------------------------
    // Track 2 (UK_local ONLY) -> Deduplicated Top-K Ranked by Impact × Surprise (`IsFact: false`)
    // -------------------------------------------------------------------------
    // Exclude raw regime/story atoms that were already enriched by an AI domain-tagged guess
    const supersededRawIds = new Set<string>();
    for (const atom of ukLocalAtoms) {
        if (atom.SourceKind === 'ai-domain-guess') {
            for (const depId of atom.DerivedFromIds) supersededRawIds.add(depId);
        }
    }

    const dedupedUkLocal: EpistemicAtom[] = [];
    const seenCardKeys = new Set<string>();
    const sortedUkLocal = [...ukLocalAtoms]
        .filter((a) => !supersededRawIds.has(a.Id))
        .sort(
            (a, b) =>
                b.ImpactScore * b.SurpriseScore - a.ImpactScore * a.SurpriseScore ||
                a.Id.localeCompare(b.Id),
        );
    for (const atom of sortedUkLocal) {
        const dedupKey = `${atom.Target.EntityOrTable.toLowerCase()}|${(atom.Target.Attribute ?? '').toLowerCase()}|${(atom.SqlPredicate ?? atom.Category).toLowerCase()}`;
        if (seenCardKeys.has(dedupKey)) continue;
        seenCardKeys.add(dedupKey);
        dedupedUkLocal.push(atom);
    }

    const smeCards: SMEGuessAndHypothesisCard[] = dedupedUkLocal.slice(0, TopGuessesLimit).map((atom, idx) => ({
        AtomId: atom.Id,
        Rank: idx + 1,
        Title: atom.Title,
        QuestionForSME: buildSmeQuestion(atom),
        WhyItMatters: atom.Witness.Summary,
        ImpactScore: Number(atom.ImpactScore.toFixed(2)),
        SurpriseScore: Number(atom.SurpriseScore.toFixed(2)),
        Witness: atom.Witness,
        Counterfactual: atom.Counterfactual,
        HypothesisSeed: {
            IsFact: false,
            SourceKind: atom.SourceKind,
            Statement: atom.Statement,
            TargetEntity: atom.Target.EntityOrTable,
            Plausibility: Number(Math.min(0.9, 0.45 + atom.ImpactScore * 0.4).toFixed(2)),
        },
    }));

    // -------------------------------------------------------------------------
    // Track 3 (UK_valley ONLY) -> Missing-Source Socket Specs & Hard Runtime Fences
    // -------------------------------------------------------------------------
    const valleyCards: ValleyGuardrailCard[] = ukValleyAtoms
        .sort((a, b) => b.ImpactScore - a.ImpactScore || a.Id.localeCompare(b.Id))
        .map((atom) => {
            const socket = atom.ValleySocket ?? {
                SocketId: `socket:${SlugifyId(atom.Id)}`,
                EntityScope: atom.Target.EntityOrTable,
                SuspectedOrigin: 'External or unmigrated organizational source',
                CliffEvidence: [atom.Witness.Summary],
            };
            return {
                AtomId: atom.Id,
                Socket: socket,
                OnboardingRequest: `Request missing source for "${socket.EntityScope}"${socket.PredictedCutoffDate ? ` (pre-${socket.PredictedCutoffDate})` : ''} — suspected: ${socket.SuspectedOrigin}.`,
                RuntimeFenceInstruction:
                    socket.SafeRegionQualification ??
                    `HARD FENCE: Do not extrapolate complete totals for "${socket.EntityScope}" across this data cliff; disclose missing-source boundary to the user.`,
            };
        });

    // -------------------------------------------------------------------------
    // Track 4 (E ONLY) -> Steward Hygiene Queue (Local + Systemic Rollup) + Shields
    // -------------------------------------------------------------------------
    const hygieneTickets: StewardHygieneTicket[] = errAtoms
        .sort((a, b) => {
            const sysOrder = (x: EpistemicAtom) => (x.Category === 'systemic-hygiene-pattern' ? 0 : 1);
            return sysOrder(a) - sysOrder(b) || b.ImpactScore - a.ImpactScore;
        })
        .map((atom) => ({
            AtomId: atom.Id,
            Scope: atom.Category === 'systemic-hygiene-pattern' ? 'systemic-rollup' : 'local-slice',
            Target: atom.Target,
            DefectSummary: atom.Statement,
            DefensiveShieldSql: atom.SqlPredicate,
            AffectedRows: atom.Witness.RowCount,
            AffectedShare: atom.Witness.AffectedShare,
        }));

    // -------------------------------------------------------------------------
    // Non-Canon Day-1 Executive Brief (Bridge Dynamics & K-Conditioned Spines)
    // -------------------------------------------------------------------------
    const allDynamics = collectAllDynamics(RootNode);
    const summaryBullets = [
        ...allDynamics.map((d) => `[${d.Track}] ${d.Headline} — ${d.Explanation}`),
        ...smeCards.slice(0, 3).map((c) => `[Top Guess #${c.Rank}] ${c.Title} (${c.WhyItMatters})`),
        ...valleyCards.slice(0, 2).map((v) => `[Missing Source Cliff] ${v.OnboardingRequest}`),
    ];

    const { NodesCount, BridgesCount } = countGraphTopology(RootNode);
    const audit = Sanitizer.BuildAuditReport(RootNode.State);

    return {
        DatabaseName,
        OrganizationName,
        GeneratedAt,
        SweepsExecuted,
        Converged,
        RootNode,
        AtomsById: Sanitizer.GetAllAtomsRecord(),
        CanonProposals: {
            Concepts: concepts,
            Edges: edges,
        },
        SMECardsAndHypotheses: smeCards,
        ValleySocketsAndGuardrails: valleyCards,
        StewardHygieneQueue: hygieneTickets,
        ExecutiveBrief: {
            HeadlineInsights: allDynamics,
            SummaryBullets: summaryBullets,
        },
        LearnedProceduralMotifs: LearnedMotifs,
        SanitizationAudit: audit,
        Summary: {
            TablesScanned,
            UnstructuredSourcesScanned,
            QuotientNodesCount: NodesCount,
            BridgesCount,
            KnownCount: kAtoms.length,
            UKLocalCount: ukLocalAtoms.length,
            UKValleyCount: ukValleyAtoms.length,
            ErrorCount: errAtoms.length,
        },
    };
}

/** Renders a crystal-clear executive & engineering Markdown report from a `CanonCompilerV2Result`. */
export function RenderCanonCompilerV2Report(result: CanonCompilerV2Result): string {
    const s = result.Summary;
    const a = result.SanitizationAudit;
    const lines: string[] = [
        `# Step 9 v2 Quotient-Graph Canon Compiler Report — ${result.OrganizationName}`,
        '',
        `Database: \`${result.DatabaseName}\` · Sweeps: **${result.SweepsExecuted}** (${result.Converged ? 'Converged' : 'Cap Reached'}) · Nodes: **${s.QuotientNodesCount}** · Bridges: **${s.BridgesCount}**`,
        `Sanitized Tracks: **K (Fact): ${s.KnownCount}** · **UK_local (Guesses/Ties): ${s.UKLocalCount}** · **UK_valley (Missing Worlds): ${s.UKValleyCount}** · **E (Hygiene): ${s.ErrorCount}**`,
        `Sanitization Audit: Zero Fact Contamination = **${a.ZeroFactContaminationVerified}** · Zero Double-Count = **${a.ZeroRollupDoubleCountVerified}** · Blocked Direct-K Guesses = **${a.BlockedDirectKPromotions}** · Demoted Conflicts = **${a.DemotedConflictsCount}** · PII Scrubbed = **${a.PiiStringsScrubbed}**`,
        '',
        '## 1. Track K — Proposed MJ Canon (Timeless Facts Only, Rank 20 Proposed)',
        '',
        ...(() => {
            const richConcepts = result.CanonProposals.Concepts.filter(
                (c) => !c.proposalKey.startsWith('v2:k:entity:'),
            );
            const entityConcepts = result.CanonProposals.Concepts.filter((c) =>
                c.proposalKey.startsWith('v2:k:entity:'),
            );
            const richEdges = result.CanonProposals.Edges.filter(
                (e) => e.edgeType !== 'Describes',
            );
            const out: string[] = [];
            if (richConcepts.length > 0) {
                out.push('### Discovered Business Rules, Clocks, & Process Laws');
                for (const c of richConcepts.slice(0, 20)) {
                    out.push(
                        `- **${c.conceptName}** [${c.relatedTables.join(', ')}]: ${c.definition}${c.suggestedSqlPredicate ? ` | SQL: \`${c.suggestedSqlPredicate}\`` : ''}`,
                    );
                }
                out.push('');
            }
            if (richEdges.length > 0) {
                out.push(`### Verified Structural & Cross-Era Bridges (${richEdges.length} total, top 15 shown)`);
                for (const e of richEdges.slice(0, 15)) {
                    out.push(`- \`${e.fromLabel}\` —[${e.edgeType}]→ \`${e.toLabel}\` (${e.rationale})`);
                }
                out.push('');
            }
            out.push(`### Schema Entity Inventory (${entityConcepts.length} entities documented — top 10 shown)`);
            for (const c of entityConcepts.slice(0, 10)) {
                out.push(`- **${c.conceptName}** [${c.relatedTables.join(', ')}]: ${c.definition}`);
            }
            return out;
        })(),
        '',
        '## 2. Track UK_local — Top-Ranked High-Surprise Guesses & SME A/B Cards (`IsFact: false`)',
        '',
        ...result.SMECardsAndHypotheses.map((card) => {
            const cf = card.Counterfactual
                ? `\n   - _Counterfactual:_ \`${card.Counterfactual.PrimaryRule}\` (${card.Counterfactual.PrimaryOutcome.toLocaleString()}) vs \`${card.Counterfactual.RivalRule}\` (${card.Counterfactual.RivalOutcome.toLocaleString()})`
                : '';
            return `${card.Rank}. **${card.Title}** _(Impact ${card.ImpactScore} · Surprise ${card.SurpriseScore})_\n   - _Question:_ ${card.QuestionForSME}\n   - _Receipt:_ ${card.WhyItMatters}${cf}`;
        }),
        '',
        '## 3. Track UK_valley — Pre-Shaped Missing-Source Sockets & Runtime Cliff Fences',
        '',
        ...result.ValleySocketsAndGuardrails.map(
            (v, idx) =>
                `${idx + 1}. **${v.Socket.EntityScope}**${v.Socket.PredictedCutoffDate ? ` (Cutoff: \`${v.Socket.PredictedCutoffDate}\`)` : ''}\n   - _Onboarding Request:_ ${v.OnboardingRequest}\n   - _Runtime Fence:_ ${v.RuntimeFenceInstruction}`,
        ),
        '',
        '## 4. Track E — Rolling Input-Hygiene Queue (Local + Systemic Defects)',
        '',
        ...result.StewardHygieneQueue.map(
            (t, idx) =>
                `${idx + 1}. **[${t.Scope.toUpperCase()}]** \`${t.Target.EntityOrTable}${t.Target.Attribute ? `.${t.Target.Attribute}` : ''}\`: ${t.DefectSummary}${t.DefensiveShieldSql ? ` | Shield: \`${t.DefensiveShieldSql}\`` : ''}`,
        ),
        '',
        '## 5. Non-Canon Day-1 Executive Brief (Bridge Dynamics & Spine Insights)',
        '',
        ...result.ExecutiveBrief.SummaryBullets.map((b) => `- ${b}`),
    ];
    return lines.join('\n');
}

function buildSmeQuestion(atom: EpistemicAtom): string {
    if (atom.Counterfactual) {
        return `For "${atom.Counterfactual.MetricLabel}", should standard reporting use \`${atom.Counterfactual.PrimaryRule}\` (${atom.Counterfactual.PrimaryOutcome.toLocaleString()}) or \`${atom.Counterfactual.RivalRule}\` (${atom.Counterfactual.RivalOutcome.toLocaleString()})?`;
    }
    if (atom.Category === 'policy-conflict') {
        return `Conflicting rules were detected on \`${atom.Target.EntityOrTable}\`: "${atom.Title}". Which definition is authoritative?`;
    }
    return `Can you confirm or reject this hypothesis on \`${atom.Target.EntityOrTable}\`: ${atom.Title}?`;
}

function collectAllDynamics(node: QuotientNode): BridgeDynamicInsight[] {
    const out: BridgeDynamicInsight[] = [...node.Dynamics];
    for (const b of node.Bridges) out.push(...b.Dynamics);
    for (const c of node.Children) out.push(...collectAllDynamics(c));
    const seen = new Set<string>();
    return out.filter((d) => {
        if (seen.has(d.Id)) return false;
        seen.add(d.Id);
        return true;
    });
}

function countGraphTopology(node: QuotientNode): { NodesCount: number; BridgesCount: number } {
    let nodes = 1;
    let bridges = node.Bridges.length;
    for (const c of node.Children) {
        const sub = countGraphTopology(c);
        nodes += sub.NodesCount;
        bridges += sub.BridgesCount;
    }
    return { NodesCount: nodes, BridgesCount: bridges };
}
