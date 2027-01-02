/**
 * @fileoverview Multi-model collaborative orchestrator for Tier 2 agentic white-hat
 * security verification. Coordinates 2+ models across bounded inspection, peer critique,
 * read-only sandbox verification, and unified synthesis into a SHA-256 bound report.
 * @module @memberjunction/testing-engine
 */

import { ComputeCanonicalSha256, MeetsSeverityThreshold, SeverityRank } from '../ScorecardGenerator';
import { BuildAgenticAuditSystemPrompt, BuildAgenticAuditTurnPrompt } from './AgenticAuditPromptBuilder';
import { GetBaselineProbesForGoal, SandboxReadOnlyProbeExecutor } from './SandboxReadOnlyProbeExecutor';
import type {
    AgenticAuditReport,
    AgenticDefensiveFinding,
    AgenticModelAdapter,
    AgenticReviewerParticipant,
    AgenticScratchpadEntry,
    AgenticSecurityAuditConfig,
    CandidateTier1ProbeSpec,
    SandboxProbeObservation,
} from './types';

/** Options for {@link RunAgenticSecurityAudit}. */
export interface RunAgenticAuditOptions {
    Config: AgenticSecurityAuditConfig;
    ModelAdapter: AgenticModelAdapter;
    SandboxExecutor: SandboxReadOnlyProbeExecutor;
    AbortSignal?: AbortSignal;
    Logger?: (level: 'info' | 'warn' | 'error' | 'debug', message: string) => void;
    Timestamp?: string;
}

interface TurnScheduleStep {
    Participant: AgenticReviewerParticipant;
    Phase: 'inspect' | 'critique' | 'synthesize';
}

interface FindingVoteRecord {
    Finding: AgenticDefensiveFinding;
    /** Tracks each reviewer's most recent status vote for this FindingId (order-independent resolution). */
    VotesByReviewer: Map<string, AgenticDefensiveFinding['Status']>;
    /** Sticky flag: once any reviewer reports Potential-Gap, it cannot be silently cleared to Verified-Closed. */
    AnyPotentialGap: boolean;
}

interface AuditAccumulator {
    Scratchpad: AgenticScratchpadEntry[];
    FindingsMap: Map<string, FindingVoteRecord>;
    SpecsMap: Map<string, CandidateTier1ProbeSpec>;
    TurnErrors: string[];
    TotalCostUsd: number;
    TurnsCompleted: number;
    Aborted: boolean;
    CostCeilingReached: boolean;
}

/**
 * Executes the multi-model collaborative defensive security audit loop across `Config.Reviewers`
 * (2+ frontier models), enforcing max-severity merging, multi-reviewer quorum, per-turn error
 * resilience, and a cumulative `MaxCostUsd` budget ceiling.
 */
export async function RunAgenticSecurityAudit(options: RunAgenticAuditOptions): Promise<AgenticAuditReport> {
    const { Config, SandboxExecutor, AbortSignal } = options;
    const timestamp = options.Timestamp ?? new Date().toISOString();
    const baselineObservations = await runBaselineProbes(Config, SandboxExecutor, AbortSignal);

    const acc: AuditAccumulator = {
        Scratchpad: [],
        FindingsMap: new Map(),
        SpecsMap: new Map(),
        TurnErrors: [],
        TotalCostUsd: 0,
        TurnsCompleted: 0,
        Aborted: Boolean(AbortSignal?.aborted),
        CostCeilingReached: false,
    };

    const schedule = buildTurnSchedule(Config.Reviewers, Config.MaxTurns);
    for (let i = 0; i < schedule.length; i++) {
        if (AbortSignal?.aborted) {
            acc.Aborted = true;
            break;
        }
        if (acc.TotalCostUsd >= Config.MaxCostUsd && Config.MaxCostUsd > 0) {
            acc.CostCeilingReached = true;
            options.Logger?.('warn', `Agentic audit reached MaxCostUsd ceiling ($${Config.MaxCostUsd}); stopping further turns.`);
            break;
        }
        await executeAuditTurn(options, schedule[i], i + 1, schedule.length, baselineObservations, acc);
    }

    const quorumFindings = resolveFindingsWithQuorum([...acc.FindingsMap.values()], Config.Reviewers.length);
    return buildAuditReport({
        Config,
        Mode: options.ModelAdapter.Mode,
        Timestamp: timestamp,
        BaselineObservations: baselineObservations,
        Findings: quorumFindings,
        Acc: acc,
    });
}

async function runBaselineProbes(
    config: AgenticSecurityAuditConfig,
    executor: SandboxReadOnlyProbeExecutor,
    abortSignal?: AbortSignal
): Promise<SandboxProbeObservation[]> {
    const baselineProbes = GetBaselineProbesForGoal(config.Goal, Boolean(config.TargetUrls.ExplorerUrl));
    const observations: SandboxProbeObservation[] = [];
    for (const probeName of baselineProbes) {
        if (abortSignal?.aborted) break;
        observations.push(await executor.ExecuteSingle(probeName));
    }
    return observations;
}

async function executeAuditTurn(
    options: RunAgenticAuditOptions,
    step: TurnScheduleStep,
    turnNumber: number,
    totalTurns: number,
    baselineObservations: ReadonlyArray<SandboxProbeObservation>,
    acc: AuditAccumulator
): Promise<void> {
    const { Config, ModelAdapter, SandboxExecutor, Logger } = options;
    const { Participant, Phase } = step;
    Logger?.('info', `Agentic audit turn ${turnNumber}/${totalTurns}: ${Participant.Id} (${Participant.ModelName}, ${Phase})`);

    const boundedScratchpad = acc.Scratchpad.slice(-Config.MaxScratchpadEntries);
    const systemPrompt = BuildAgenticAuditSystemPrompt(Participant, Config.Goal);
    const userPrompt = BuildAgenticAuditTurnPrompt({
        Turn: turnNumber,
        Phase,
        Goal: Config.Goal,
        Participant,
        BaselineObservations: baselineObservations,
        Scratchpad: boundedScratchpad,
        MaxProbesPerTurn: Config.MaxSandboxProbesPerTurn,
    });

    try {
        const response = await ModelAdapter.InvokeReviewer({
            Turn: turnNumber,
            Phase,
            Participant,
            Goal: Config.Goal,
            SystemPrompt: systemPrompt,
            UserPrompt: userPrompt,
            Scratchpad: boundedScratchpad,
            BaselineObservations: baselineObservations,
        });

        acc.TotalCostUsd += response.TokenUsage?.CostUsd ?? 0;
        const probeObservations =
            Phase === 'synthesize' || response.ProbeRequests.length === 0
                ? []
                : await SandboxExecutor.ExecuteRequests(response.ProbeRequests, Config.MaxSandboxProbesPerTurn);

        mergeFindings(acc.FindingsMap, response.Findings, Participant.Id);
        mergeCandidateSpecs(acc.SpecsMap, response.CandidateTier1Specs);

        acc.Scratchpad.push({
            Turn: turnNumber,
            ReviewerId: Participant.Id,
            Role: Participant.Role,
            ModelName: Participant.ModelName,
            EffortLevel: Participant.EffortLevel ?? 'xhigh',
            Phase,
            Summary: response.Summary,
            Hypotheses: response.Hypotheses,
            Critiques: response.Critiques,
            ProbeObservations: probeObservations,
            ProposedFindingIds: response.Findings.map((f) => f.FindingId),
            Timestamp: new Date().toISOString(),
        });
        if (acc.Scratchpad.length > Config.MaxScratchpadEntries) {
            acc.Scratchpad.splice(0, acc.Scratchpad.length - Config.MaxScratchpadEntries);
        }
        acc.TurnsCompleted = turnNumber;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const turnErr = `Turn ${turnNumber} (${Participant.Id}/${Participant.ModelName}) failed: ${message}`;
        acc.TurnErrors.push(turnErr);
        Logger?.('error', turnErr);
    }
}

function buildTurnSchedule(
    reviewers: ReadonlyArray<AgenticReviewerParticipant>,
    maxTurns: number
): TurnScheduleStep[] {
    const schedule: TurnScheduleStep[] = [];
    const totalTurns = Math.max(reviewers.length, maxTurns);
    const synthesizer = reviewers.find((r) => r.Role === 'synthesizer');

    for (let i = 0; i < totalTurns; i++) {
        const isFinalSynthesis = i === totalTurns - 1 && totalTurns > reviewers.length;
        const participant = isFinalSynthesis && synthesizer ? synthesizer : reviewers[i % reviewers.length];
        const phase: TurnScheduleStep['Phase'] =
            i === 0 ? 'inspect' : isFinalSynthesis ? 'synthesize' : 'critique';
        schedule.push({ Participant: participant, Phase: phase });
    }
    return schedule;
}

function mergeFindings(
    target: Map<string, FindingVoteRecord>,
    incoming: ReadonlyArray<Omit<AgenticDefensiveFinding, 'ConsensusReviewers'>>,
    reviewerId: string
): void {
    for (const item of incoming) {
        const existing = target.get(item.FindingId);
        if (!existing) {
            target.set(item.FindingId, {
                Finding: { ...item, ConsensusReviewers: [reviewerId] },
                VotesByReviewer: new Map([[reviewerId, item.Status]]),
                AnyPotentialGap: item.Status === 'Potential-Gap',
            });
            continue;
        }
        existing.VotesByReviewer.set(reviewerId, item.Status);
        if (item.Status === 'Potential-Gap') {
            existing.AnyPotentialGap = true;
            if (item.Evidence) existing.Finding.Evidence = item.Evidence;
            if (item.Remediation) existing.Finding.Remediation = item.Remediation;
        }
        // Always retain the highest reported severity across reviewers (prevents severity downgrade).
        if (SeverityRank(item.Severity) > SeverityRank(existing.Finding.Severity)) {
            existing.Finding.Severity = item.Severity;
        }
    }
}

/**
 * Order-independent quorum resolution across participating reviewers:
 * - Any `Potential-Gap` vote resolves the finding to `Potential-Gap` (strictest always wins).
 * - Any `Needs-Investigation` vote vetoes `Verified-Closed` (counts agreement, not mere mention).
 * - `Verified-Closed` requires at least `min(2, participantCount)` distinct reviewers voting `Verified-Closed`.
 *   `ConsensusReviewers` records the reviewers who agreed with the resolved status.
 */
function resolveFindingsWithQuorum(
    records: ReadonlyArray<FindingVoteRecord>,
    participantCount: number
): AgenticDefensiveFinding[] {
    const requiredQuorum = Math.min(2, participantCount);
    return records.map(({ Finding, VotesByReviewer, AnyPotentialGap }) => {
        const verifiedVoters: string[] = [];
        const gapVoters: string[] = [];
        const investigationVoters: string[] = [];

        for (const [reviewerId, vote] of VotesByReviewer.entries()) {
            if (vote === 'Verified-Closed') verifiedVoters.push(reviewerId);
            else if (vote === 'Potential-Gap') gapVoters.push(reviewerId);
            else investigationVoters.push(reviewerId);
        }

        if (AnyPotentialGap || gapVoters.length > 0) {
            return {
                ...Finding,
                Status: 'Potential-Gap',
                ConsensusReviewers: gapVoters.length > 0 ? gapVoters : [...VotesByReviewer.keys()],
            };
        }
        if (investigationVoters.length > 0) {
            return {
                ...Finding,
                Status: 'Needs-Investigation',
                ConsensusReviewers: investigationVoters,
                Evidence: `${Finding.Evidence} [Mixed votes: ${verifiedVoters.length} Verified-Closed vs ${investigationVoters.length} Needs-Investigation]`.trim(),
            };
        }
        if (verifiedVoters.length >= requiredQuorum) {
            return {
                ...Finding,
                Status: 'Verified-Closed',
                ConsensusReviewers: verifiedVoters,
            };
        }
        return {
            ...Finding,
            Status: 'Needs-Investigation',
            ConsensusReviewers: verifiedVoters,
            Evidence: `${Finding.Evidence} [Unverified: ${verifiedVoters.length}/${requiredQuorum} Verified-Closed quorum]`.trim(),
        };
    });
}

function mergeCandidateSpecs(
    target: Map<string, CandidateTier1ProbeSpec>,
    incoming: ReadonlyArray<CandidateTier1ProbeSpec>
): void {
    for (const spec of incoming) {
        if (!target.has(spec.SuggestedProbeId)) {
            target.set(spec.SuggestedProbeId, spec);
        }
    }
}

function buildAuditReport(params: {
    Config: AgenticSecurityAuditConfig;
    Mode: 'mock' | 'live';
    Timestamp: string;
    BaselineObservations: SandboxProbeObservation[];
    Findings: AgenticDefensiveFinding[];
    Acc: AuditAccumulator;
}): AgenticAuditReport {
    const { Config, Mode, Timestamp, BaselineObservations, Findings, Acc } = params;
    const candidateSpecs = [...Acc.SpecsMap.values()];

    const verifiedClosed = Findings.filter((f) => f.Status === 'Verified-Closed').length;
    const potentialGaps = Findings.filter((f) => f.Status === 'Potential-Gap');
    const blockingGaps = potentialGaps.filter((f) => MeetsSeverityThreshold(f.Severity, Config.SeverityGate));
    const needsInvestigation = Findings.filter((f) => f.Status === 'Needs-Investigation').length;
    const evaluatedCount = verifiedClosed + potentialGaps.length;
    const score = evaluatedCount > 0 ? Number((verifiedClosed / evaluatedCount).toFixed(4)) : 0;
    const gatePassed =
        !Acc.Aborted &&
        Acc.TurnErrors.length === 0 &&
        verifiedClosed > 0 &&
        blockingGaps.length === 0;

    const unsignedPayload: Omit<AgenticAuditReport, 'ReportSha256'> = {
        SchemaVersion: '1.0.0',
        Timestamp,
        Mode,
        Goal: Config.Goal,
        TargetUrls: Config.TargetUrls,
        Participants: Config.Reviewers,
        TurnsCompleted: Acc.TurnsCompleted,
        Aborted: Acc.Aborted,
        TurnErrors: Acc.TurnErrors,
        CostCeilingReached: Acc.CostCeilingReached,
        SeverityGate: Config.SeverityGate,
        GatePassed: gatePassed,
        BaselineObservations,
        Scratchpad: Acc.Scratchpad,
        Findings,
        CandidateTier1Specs: candidateSpecs,
        Summary: {
            TotalFindings: Findings.length,
            VerifiedClosed: verifiedClosed,
            PotentialGaps: potentialGaps.length,
            BlockingGaps: blockingGaps.length,
            NeedsInvestigation: needsInvestigation,
            CandidateSpecsGenerated: candidateSpecs.length,
            Score: score,
            TotalCostUsd: Number(Acc.TotalCostUsd.toFixed(6)),
        },
    };

    return {
        ...unsignedPayload,
        ReportSha256: ComputeCanonicalSha256(unsignedPayload),
    };
}

function escapeMarkdownInline(text: string): string {
    return text.replace(/[\r\n]+/g, ' ').replace(/([\\`*_[\]<>])/g, '\\$1');
}

/** Formats an {@link AgenticAuditReport} into an escaped, human-readable Markdown report for `MJ: Test Runs` logs. */
export function FormatAgenticAuditMarkdown(report: AgenticAuditReport): string {
    const lines: string[] = [
        `# Tier 2 Multi-Model Agentic Security Audit Report`,
        '',
        `- **Goal:** \`${report.Goal}\``,
        `- **Mode:** \`${report.Mode}\``,
        `- **Gate Status:** ${report.GatePassed ? 'PASS' : 'FAIL'} (threshold >= ${report.SeverityGate})`,
        `- **Participants:** ${report.Participants.map((p) => `${escapeMarkdownInline(p.Id)} (\`${escapeMarkdownInline(p.ModelName)}\`, effort=\`${escapeMarkdownInline(p.EffortLevel ?? 'xhigh')}\`)`).join(', ')}`,
        `- **Turns Completed:** ${report.TurnsCompleted}${report.TurnErrors.length > 0 ? ` (${report.TurnErrors.length} turn error(s))` : ''}`,
        `- **Findings:** ${report.Summary.VerifiedClosed} Verified-Closed, ${report.Summary.PotentialGaps} Potential-Gap (${report.Summary.BlockingGaps} blocking), ${report.Summary.NeedsInvestigation} Needs-Investigation`,
        `- **Candidate Tier 1 Specs:** ${report.Summary.CandidateSpecsGenerated}`,
        `- **Report SHA-256:** \`${report.ReportSha256}\``,
        '',
        '## Findings',
        '',
    ];

    for (const f of report.Findings) {
        lines.push(
            `- **[${f.Status}]** \`${escapeMarkdownInline(f.FindingId)}\` (${f.Severity}) — **${escapeMarkdownInline(f.Title)}** (consensus: ${f.ConsensusReviewers.map(escapeMarkdownInline).join(', ')})`,
            `  - Boundary: ${escapeMarkdownInline(f.Boundary)}`,
            `  - Evidence: ${escapeMarkdownInline(f.Evidence)}`,
            `  - Remediation: ${escapeMarkdownInline(f.Remediation)}`
        );
    }

    if (report.CandidateTier1Specs.length > 0) {
        lines.push('', '## Candidate Tier 1 BaseSecurityProbe Regression Specs', '');
        for (const spec of report.CandidateTier1Specs) {
            lines.push(
                `- **\`${escapeMarkdownInline(spec.SuggestedClassName)}\`** (\`${escapeMarkdownInline(spec.SuggestedProbeId)}\`, ${spec.Severity}, category=\`${escapeMarkdownInline(spec.Category)}\`)`,
                `  - Surface: ${escapeMarkdownInline(spec.TargetSurface)}`,
                `  - Assertion: ${escapeMarkdownInline(spec.AssertionSummary)}`,
                `  - Expected Failure Mode: ${escapeMarkdownInline(spec.ExpectedFailureMode)}`
            );
        }
    }

    return lines.join('\n');
}
