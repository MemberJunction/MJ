/**
 * Step 9 v2 (Converged) — High-Level Orchestrator (`ConvergedCanonCompilerV2`).
 *
 * Ties together the empirically converged 4-stage pipeline validated across 4 heterogeneous
 * enterprise SQL databases (`CASE_Local`, `CVMIC_Local`, `more_cheese_scale` Multi-SaaS, `MJ_DogShelter`):
 *
 *   - Stage 1 (`InfoMapQuotientBuilder.ts`): `Q0-F` — Declared FKs + Shannon Self-Information IDF +
 *     Modality-Centered Embeddings + Rescue-Only Empirical Key & Doc Anchoring + InfoMap `min L(M)` +
 *     Adaptive Dynamic Depth (`|P| >= 45`) + Generic <-> Specific ranking.
 *   - Stage 2A (`ShannonInformationField.ts`): Pure math, Zero-PII Univariate Entropy Residual +
 *     Ordered Temporal Regime Kinks + `k >= 10` Functional Conditional Entropy/MI (`I(X;Y)`, `H(Y|X)`, `U`).
 *   - Stage 2B (`ConvergedCanonCompilerV2`): Multi-turn Active-Skeptic Part Investigation +
 *     Depth-0 Mendeleev Structural Symmetry (`V -> Empty Slots`), Emergent Cancellation,
 *     Systemic Track-E Rollup, `Q_0 -> Q_1` Empirical Graph Reshaping, & Mechanical Epistemic Sanitization.
 *   - Stage 3 (`GeneratorSetDistiller.ts`): Lossless Mechanical Generator-Set Union Distillation
 *     with Coverage Safety Net + Mechanical Probe Gate + Zero-PII Audit -> `ConvergedCanonBundle`.
 */

import {
    ApplyQuotientReshapeDelta,
    BuildInfoMapQuotientGraph,
    type InfoMapBuilderOptions,
    type QuotientGraphV2,
    type QuotientMacroPart,
    type QuotientReshapeDelta,
    type QuotientUnitInput,
} from './InfoMapQuotientBuilder.js';
import type { OrgInformationField, PartInformationField } from './ShannonInformationField.js';
import {
    DistillLosslessCanonBundle,
    GeneratorSetUnionRollup,
    NormalizeAndSanitizeFindings,
    type ConvergedCanonBundle,
    type EmergentCancellationRecord,
    type InducedOrgInvariant,
    type Stage2CompilationResult,
    type Stage2CompiledEdge,
    type Stage2CompiledFinding,
    type Stage3LlmGroupingPayload,
    type SystemicErrorRollupRecord,
} from './GeneratorSetDistiller.js';

export interface PartInvestigationInput {
    Part: QuotientMacroPart;
    InformationField?: PartInformationField;
    DownwardTicket?: {
        TargetPartId: string;
        EmptySlotFromV: string;
        Question: string;
        ContextFromSiblings: string;
    };
    Sweep: number;
}

export interface PartInvestigationOutput {
    PartId: string;
    PartLabel: string;
    ExecutiveSummary: string;
    Findings: Partial<Stage2CompiledFinding>[];
    Edges: Stage2CompiledEdge[];
    ExecutedProbeIds: string[];
    ProbesAttempted: number;
}

export interface RootMendeleevInput {
    OrganizationName: string;
    QuotientGraph: QuotientGraphV2;
    PartSummaries: Array<{
        PartId: string;
        PartLabel: string;
        ExecutiveSummary: string;
        Findings: Stage2CompiledFinding[];
        Edges: Stage2CompiledEdge[];
    }>;
}

export interface RootMendeleevOutput {
    OrgExecutiveSummary: string;
    Findings: Partial<Stage2CompiledFinding>[];
    CrossPartEdges: Stage2CompiledEdge[];
    ExecutedProbeIds: string[];
    ProbesAttempted: number;
    InducedInvariantsV: InducedOrgInvariant[];
    EmergentCancellations: EmergentCancellationRecord[];
    SystemicErrorRollups: SystemicErrorRollupRecord[];
    GraphReshapeDelta: QuotientReshapeDelta;
    DownwardTickets: Array<{
        TargetPartId: string;
        EmptySlotFromV: string;
        Question: string;
        ContextFromSiblings: string;
    }>;
}

/** Pluggable LLM/Investigator transport keeping the compiler core 100% vendor-agnostic and testable. */
export interface ConvergedCompilerTransport {
    InvestigatePart(input: PartInvestigationInput): Promise<PartInvestigationOutput>;
    RunRootMendeleevPass(input: RootMendeleevInput): Promise<RootMendeleevOutput>;
    DistillBusinessCanon(stage2: Stage2CompilationResult): Promise<Stage3LlmGroupingPayload>;
}

export interface ConvergedCompileInput {
    DatabaseName: string;
    OrganizationName: string;
    Units: readonly QuotientUnitInput[];
    InformationField?: OrgInformationField;
    QuotientOptions?: InfoMapBuilderOptions;
    Transport: ConvergedCompilerTransport;
    /** Maximum surgical Sweep-2 Downward Tickets executed from Root Mendeleev pass (default: 2). */
    MaxDownwardTickets?: number;
    NowIso?: string;
}

export interface ConvergedCompileOutput {
    InitialGraphQ0: QuotientGraphV2;
    ReshapedGraphQ1: QuotientGraphV2;
    Stage2: Stage2CompilationResult;
    Bundle: ConvergedCanonBundle;
}

/**
 * Resolves the exact Stage-2A `PartInformationField` for a Part by table-set matching,
 * remaining immune to `Q0` part-ID renumbering when additional documents are supplied.
 */
export function ResolveInformationFieldForPart(
    orgField: OrgInformationField | undefined,
    part: QuotientMacroPart,
): PartInformationField | undefined {
    if (!orgField) return undefined;
    const partTables = part.Units.filter((u) => u.Modality === 'table').map((u) => u.Title);
    const tblSet = new Set(partTables);
    const exact = orgField.Parts.find((p) => p.PartId === part.Id);
    if (exact && exact.Tables.length === partTables.length && partTables.every((t) => exact.Tables.includes(t))) {
        return exact;
    }

    const deadByTable: Record<string, string[]> = {};
    for (const p of orgField.Parts) {
        for (const [t, cols] of Object.entries(p.DeadOrConstantByTable)) {
            if (tblSet.has(t)) deadByTable[t] = cols;
        }
    }
    return {
        PartId: part.Id,
        PartLabel: part.Label,
        Tables: partTables,
        DeadOrConstantByTable: deadByTable,
        UnivariateSurprises: orgField.Parts
            .flatMap((p) => p.UnivariateSurprises)
            .filter((u) => tblSet.has(u.Table))
            .sort((a, b) => b.AnomalyScoreBits - a.AnomalyScoreBits),
        TemporalKinks: orgField.Parts
            .flatMap((p) => p.TemporalKinks)
            .filter((k) => tblSet.has(k.Table))
            .sort((a, b) => b.ScoreBits - a.ScoreBits),
        VerifiedEdges: orgField.Parts
            .flatMap((p) => p.VerifiedEdges)
            .filter((e) => tblSet.has(e.FromTable) && tblSet.has(e.ToTable)),
        FunctionalSignals: orgField.Parts
            .flatMap((p) => p.FunctionalSignals)
            .filter((s) => tblSet.has(s.Table))
            .sort((a, b) => b.Score - a.Score),
    };
}

/** Production orchestrator for the converged Step 9 v2 Institutional Canon Compiler. */
export class ConvergedCanonCompilerV2 {
    public async Compile(input: ConvergedCompileInput): Promise<ConvergedCompileOutput> {
        // Stage 1: Deterministic Q0-F Quotient Graph Decomposition
        const q0 = BuildInfoMapQuotientGraph(input.Units, input.QuotientOptions);
        const activeParts = q0.Parts.filter((p) => !p.IsIsolated);

        const allSanitizedFindings: Stage2CompiledFinding[] = [];
        const allEdges: Stage2CompiledEdge[] = [];
        const allSanitizerNotes: string[] = [];
        let totalAttempted = 0;
        let totalSucceeded = 0;

        // Stage 2B (Sweep 1): Part-Level Active-Skeptic Investigation
        const partSummaries: RootMendeleevInput['PartSummaries'] = [];
        for (const part of activeParts) {
            const pField = ResolveInformationFieldForPart(input.InformationField, part);
            const res = await input.Transport.InvestigatePart({
                Part: part,
                InformationField: pField,
                Sweep: 1,
            });
            const okProbes = new Set(res.ExecutedProbeIds);
            const san = NormalizeAndSanitizeFindings(res.Findings, okProbes, part.Id, part.Label, 1);
            totalAttempted += res.ProbesAttempted;
            totalSucceeded += okProbes.size;
            allSanitizedFindings.push(...san.Findings);
            allSanitizerNotes.push(...san.Notes);
            const taggedEdges = res.Edges.map((e) => ({ ...e, SourcePart: part.Label }));
            allEdges.push(...taggedEdges);
            partSummaries.push({
                PartId: part.Id,
                PartLabel: part.Label,
                ExecutiveSummary: res.ExecutiveSummary,
                Findings: san.Findings,
                Edges: taggedEdges,
            });
        }

        // Depth-0 Root Synthesis + Mendeleev Symmetry (V ↓) + Systemic E + Q0 -> Q1 Reshape
        const rootOut = await input.Transport.RunRootMendeleevPass({
            OrganizationName: input.OrganizationName,
            QuotientGraph: q0,
            PartSummaries: partSummaries,
        });
        const rootOk = new Set(rootOut.ExecutedProbeIds);
        const rootSan = NormalizeAndSanitizeFindings(rootOut.Findings, rootOk, 'root', 'Organization Root', 1);
        totalAttempted += rootOut.ProbesAttempted;
        totalSucceeded += rootOk.size;
        allSanitizedFindings.push(...rootSan.Findings);
        allSanitizerNotes.push(...rootSan.Notes);
        allEdges.push(...rootOut.CrossPartEdges.map((e) => ({ ...e, SourcePart: 'Organization Root' })));

        // Sweep 2: Surgical Downward Tickets (capped cleanly; 0 on tiny 1-2 Part orgs!)
        const maxTickets = activeParts.length <= 2 ? 0 : (input.MaxDownwardTickets ?? 2);
        const tickets = (rootOut.DownwardTickets ?? []).slice(0, maxTickets);
        let sweepsRun = 1;
        for (const tk of tickets) {
            const target = activeParts.find((p) => p.Id === tk.TargetPartId);
            if (!target) continue;
            sweepsRun = 2;
            const res = await input.Transport.InvestigatePart({
                Part: target,
                InformationField: ResolveInformationFieldForPart(input.InformationField, target),
                DownwardTicket: tk,
                Sweep: 2,
            });
            const okProbes = new Set(res.ExecutedProbeIds);
            const san = NormalizeAndSanitizeFindings(res.Findings, okProbes, target.Id, target.Label, 2);
            totalAttempted += res.ProbesAttempted;
            totalSucceeded += okProbes.size;
            allSanitizedFindings.push(...san.Findings);
            allSanitizerNotes.push(...san.Notes);
            allEdges.push(...res.Edges.map((e) => ({ ...e, SourcePart: target.Label })));
        }

        // Generator-Set Union Rollup + Emergent Cancellation
        const rollup = GeneratorSetUnionRollup(allSanitizedFindings, rootOut.EmergentCancellations ?? []);

        // Apply Empirical Q0 -> Q1 Graph Reshape
        const reshapeDelta: QuotientReshapeDelta = rootOut.GraphReshapeDelta ?? {
            ReattachedUnits: [],
            EvictedUnits: [],
            RegimeSplitRecommendations: [],
        };
        const { ReshapedGraph: q1 } = ApplyQuotientReshapeDelta(q0, reshapeDelta);

        const stage2: Stage2CompilationResult = {
            DatabaseName: input.DatabaseName,
            OrganizationName: input.OrganizationName,
            SweepsRun: sweepsRun,
            TotalProbesAttempted: totalAttempted,
            TotalProbesSucceeded: totalSucceeded,
            OrgExecutiveSummary: rootOut.OrgExecutiveSummary,
            InducedInvariantsV: rootOut.InducedInvariantsV ?? [],
            EmergentCancellations: rootOut.EmergentCancellations ?? [],
            SystemicErrorRollups: rootOut.SystemicErrorRollups ?? [],
            GraphReshapeDelta: reshapeDelta,
            Findings: rollup.ActiveFindings,
            Edges: allEdges,
            SanitizerNotes: allSanitizerNotes,
        };

        // Stage 3: Lossless Mechanical Generator-Set Union Distillation
        const llmGrouping = await input.Transport.DistillBusinessCanon(stage2);
        const tablesScanned = input.Units.filter((u) => u.Modality === 'table').length;
        const docsScanned = input.Units.filter((u) => u.Modality !== 'table').length;
        const bundle = DistillLosslessCanonBundle({
            Stage2: stage2,
            LlmGrouping: llmGrouping,
            TablesScanned: tablesScanned,
            DocsScanned: docsScanned,
            MergedDuplicatesCount: rollup.MergedDuplicatesCount,
            EmergentCancellationsCount: rollup.CancelledCount,
            NowIso: input.NowIso,
        });

        return { InitialGraphQ0: q0, ReshapedGraphQ1: q1, Stage2: stage2, Bundle: bundle };
    }
}
