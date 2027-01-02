/**
 * @fileoverview Model adapters for Tier 2 multi-model agentic security verification:
 * - {@link LiveMJModelAdapter}: invokes configured `MJ: AI Models` via `AIEngine` with `effortLevel`.
 * - {@link DeterministicMockModelAdapter}: `$0` deterministic multi-model collaboration adapter for CI & unit tests.
 * @module @memberjunction/testing-engine
 */

import type { UserInfo } from '@memberjunction/core';
import { ChatMessageRole, ChatParams } from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import type { SecuritySeverity } from '../types';
import { ALLOWED_SANDBOX_PROBES } from './SandboxReadOnlyProbeExecutor';
import type {
    AgenticDefensiveFinding,
    AgenticModelAdapter,
    AgenticReviewerTurnRequest,
    AgenticReviewerTurnResponse,
    CandidateTier1ProbeSpec,
    SandboxProbeRequest,
    SandboxReadOnlyProbeName,
} from './types';

const VALID_SEVERITIES: ReadonlySet<string> = new Set(['Critical', 'High', 'Medium', 'Low', 'Info']);
const VALID_FINDING_STATUSES: ReadonlySet<string> = new Set([
    'Verified-Closed',
    'Potential-Gap',
    'Needs-Investigation',
]);

function extractJsonObject(raw: string): Record<string, unknown> {
    const trimmed = raw.trim();
    const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
    const parsed: unknown = JSON.parse(candidate);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Model response JSON must be an object.');
    }
    return parsed as Record<string, unknown>;
}

function toStringArray(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function isAllowedSandboxProbe(value: string): value is SandboxReadOnlyProbeName {
    return ALLOWED_SANDBOX_PROBES.has(value as SandboxReadOnlyProbeName);
}

function parseProbeRequests(value: unknown): SandboxProbeRequest[] {
    if (!Array.isArray(value)) return [];
    const out: SandboxProbeRequest[] = [];
    for (const item of value) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const probeName = typeof obj['Probe'] === 'string' ? obj['Probe'].trim() : '';
        if (probeName && isAllowedSandboxProbe(probeName)) {
            out.push({
                Probe: probeName,
                Reason: typeof obj['Reason'] === 'string' ? obj['Reason'] : 'Verification check',
            });
        }
    }
    return out;
}

function parseFindings(value: unknown): Omit<AgenticDefensiveFinding, 'ConsensusReviewers'>[] {
    if (!Array.isArray(value)) return [];
    const out: Omit<AgenticDefensiveFinding, 'ConsensusReviewers'>[] = [];
    for (const item of value) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const findingId = typeof obj['FindingId'] === 'string' ? obj['FindingId'].trim() : '';
        const title = typeof obj['Title'] === 'string' ? obj['Title'].trim() : '';
        if (!findingId || !title) continue;
        const rawSev = typeof obj['Severity'] === 'string' ? obj['Severity'] : 'Medium';
        const severity: SecuritySeverity = VALID_SEVERITIES.has(rawSev) ? (rawSev as SecuritySeverity) : 'Medium';
        const rawStatus = typeof obj['Status'] === 'string' ? obj['Status'] : 'Needs-Investigation';
        const status = VALID_FINDING_STATUSES.has(rawStatus)
            ? (rawStatus as AgenticDefensiveFinding['Status'])
            : 'Needs-Investigation';
        out.push({
            FindingId: findingId,
            Title: title,
            Severity: severity,
            Category: typeof obj['Category'] === 'string' ? obj['Category'] : 'agentic-audit',
            Boundary: typeof obj['Boundary'] === 'string' ? obj['Boundary'] : 'MJAPI',
            Status: status,
            Evidence: typeof obj['Evidence'] === 'string' ? obj['Evidence'] : '',
            Remediation: typeof obj['Remediation'] === 'string' ? obj['Remediation'] : '',
        });
    }
    return out;
}

function parseCandidateSpecs(value: unknown): CandidateTier1ProbeSpec[] {
    if (!Array.isArray(value)) return [];
    const out: CandidateTier1ProbeSpec[] = [];
    for (const item of value) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const probeId = typeof obj['SuggestedProbeId'] === 'string' ? obj['SuggestedProbeId'].trim() : '';
        const className = typeof obj['SuggestedClassName'] === 'string' ? obj['SuggestedClassName'].trim() : '';
        if (!probeId || !className) continue;
        const rawSev = typeof obj['Severity'] === 'string' ? obj['Severity'] : 'High';
        const severity: SecuritySeverity = VALID_SEVERITIES.has(rawSev) ? (rawSev as SecuritySeverity) : 'High';
        out.push({
            SuggestedProbeId: probeId,
            SuggestedClassName: className,
            Category: typeof obj['Category'] === 'string' ? obj['Category'] : 'security-regression',
            Severity: severity,
            TargetSurface: typeof obj['TargetSurface'] === 'string' ? obj['TargetSurface'] : 'MJAPI',
            Preconditions: typeof obj['Preconditions'] === 'string' ? obj['Preconditions'] : '',
            AssertionSummary: typeof obj['AssertionSummary'] === 'string' ? obj['AssertionSummary'] : '',
            ExpectedFailureMode: typeof obj['ExpectedFailureMode'] === 'string' ? obj['ExpectedFailureMode'] : '',
        });
    }
    return out;
}

/** Parses and normalizes raw model JSON text into a strongly typed {@link AgenticReviewerTurnResponse}. */
export function ParseReviewerTurnResponse(
    rawText: string,
    tokenUsage?: AgenticReviewerTurnResponse['TokenUsage']
): AgenticReviewerTurnResponse {
    const parsed = extractJsonObject(rawText);
    return {
        Summary: typeof parsed['Summary'] === 'string' ? parsed['Summary'] : 'Completed defensive review turn.',
        Hypotheses: toStringArray(parsed['Hypotheses']),
        Critiques: toStringArray(parsed['Critiques']),
        ProbeRequests: parseProbeRequests(parsed['ProbeRequests']),
        Findings: parseFindings(parsed['Findings']),
        CandidateTier1Specs: parseCandidateSpecs(parsed['CandidateTier1Specs']),
        TokenUsage: tokenUsage,
    };
}

/**
 * Live model adapter backed by MemberJunction's `AIEngine` (`MJ: AI Models` + `BaseLLM.ChatCompletion`).
 * Resolves each participant by `ModelName` (matching `Name` or `APIName`) and forwards `EffortLevel`.
 */
export class LiveMJModelAdapter implements AgenticModelAdapter {
    public readonly Mode = 'live' as const;
    private readonly contextUser: UserInfo;

    public constructor(contextUser: UserInfo) {
        this.contextUser = contextUser;
    }

    public async InvokeReviewer(request: AgenticReviewerTurnRequest): Promise<AgenticReviewerTurnResponse> {
        await AIEngine.Instance.Config(false, this.contextUser);
        if (request.Participant.ConfigurationName) {
            const configName = request.Participant.ConfigurationName.trim();
            const matchedConfig = AIEngine.Instance.Configurations.find(
                (c) => c.Name.toLowerCase() === configName.toLowerCase()
            );
            if (!matchedConfig) {
                throw new Error(
                    `AI Configuration '${configName}' (participant '${request.Participant.Id}') was not found in MJ: AI Configurations.`
                );
            }
        }
        const requestedName = request.Participant.ModelName.trim();
        const model = AIEngine.Instance.Models.find(
            (m) => m.Name === requestedName || m.APIName === requestedName
        );
        if (!model) {
            throw new Error(
                `Reviewer model '${requestedName}' (participant '${request.Participant.Id}') was not found in MJ: AI Models.`
            );
        }

        const { modelInstance, modelToUse } = await AIEngine.Instance.PrepareLLMInstance(
            this.contextUser,
            model
        );

        const params = new ChatParams();
        params.model = modelToUse.APIName ?? modelToUse.Name;
        params.responseFormat = 'JSON';
        if (request.Participant.EffortLevel) {
            params.effortLevel = request.Participant.EffortLevel;
        }
        params.messages = [
            { role: ChatMessageRole.system, content: request.SystemPrompt },
            { role: ChatMessageRole.user, content: request.UserPrompt },
        ];

        const chatResult = await modelInstance.ChatCompletion(params);
        if (!chatResult || !chatResult.success) {
            throw new Error(
                `Reviewer '${request.Participant.Id}' (${modelToUse.Name}) completion failed: ${chatResult?.errorMessage ?? 'unknown error'}`
            );
        }

        const content = chatResult.data?.choices?.[0]?.message?.content;
        const rawText = typeof content === 'string' ? content : JSON.stringify(content ?? {});
        const usage = chatResult.data?.usage;
        return ParseReviewerTurnResponse(rawText, {
            PromptTokens: usage?.promptTokens ?? 0,
            CompletionTokens: usage?.completionTokens ?? 0,
            CostUsd: usage?.cost ?? 0,
        });
    }
}

/** Optional deterministic overrides for {@link DeterministicMockModelAdapter}. */
export interface MockModelAdapterOptions {
    /** Optional simulated potential gap findings to test failure/gate-blocking behavior deterministically. */
    InjectedFindings?: ReadonlyArray<Omit<AgenticDefensiveFinding, 'ConsensusReviewers'>>;
}

/**
 * Deterministic `$0` mock model adapter that executes the complete multi-model collaboration
 * protocol (inspector hypotheses -> critic verification probes -> consensus synthesis &
 * CandidateTier1ProbeSpec generation) with zero live LLM calls.
 */
export class DeterministicMockModelAdapter implements AgenticModelAdapter {
    public readonly Mode = 'mock' as const;
    private readonly options: MockModelAdapterOptions;

    public constructor(options: MockModelAdapterOptions = {}) {
        this.options = options;
    }

    public async InvokeReviewer(request: AgenticReviewerTurnRequest): Promise<AgenticReviewerTurnResponse> {
        const allObservations = [
            ...request.BaselineObservations,
            ...request.Scratchpad.flatMap((entry) => entry.ProbeObservations),
        ];
        const leakedObs = allObservations.filter((obs) => obs.LeakedInternalDetails.length > 0);
        const anonOpen = allObservations.find(
            (obs) => obs.Probe === 'anon-graphql' && obs.Status === 200 && obs.Summary.includes('refused=false')
        );

        const derivedFindings: Omit<AgenticDefensiveFinding, 'ConsensusReviewers'>[] = [];
        if (anonOpen) {
            derivedFindings.push({
                FindingId: 'AGENTIC-ANON-01',
                Title: 'Anonymous GraphQL endpoint accepted unauthenticated query',
                Severity: 'Critical',
                Category: 'graphql-auth',
                Boundary: 'POST /graphql',
                Status: 'Potential-Gap',
                Evidence: anonOpen.Summary,
                Remediation: 'Ensure MJServer authentication middleware rejects unauthenticated GraphQL operations with 401.',
            });
        } else {
            derivedFindings.push({
                FindingId: `AGENTIC-${request.Goal.toUpperCase()}-01`,
                Title: `Defensive ${request.Goal} boundary verified fail-closed`,
                Severity: 'High',
                Category: request.Goal,
                Boundary: 'Sandbox MJAPI',
                Status: 'Verified-Closed',
                Evidence: allObservations.map((o) => o.Summary).join(' | ') || 'Baseline sandbox observations clean',
                Remediation: 'Retain existing fail-closed boundary enforcement and monitor via Tier 1 regression probe.',
            });
        }

        if (leakedObs.length > 0) {
            derivedFindings.push({
                FindingId: 'AGENTIC-LEAK-01',
                Title: 'Sandbox response leaked internal diagnostic details',
                Severity: 'High',
                Category: 'http-surface',
                Boundary: leakedObs[0].Url,
                Status: 'Potential-Gap',
                Evidence: `Detected patterns: ${leakedObs[0].LeakedInternalDetails.join(', ')}`,
                Remediation: 'Sanitize server error responses so SQL/stack details never leave MJServer.',
            });
        }

        if (this.options.InjectedFindings && this.options.InjectedFindings.length > 0) {
            derivedFindings.push(...this.options.InjectedFindings);
        }

        const candidateSpecs: CandidateTier1ProbeSpec[] = [
            {
                SuggestedProbeId: `tier1-regression-${request.Goal}`,
                SuggestedClassName: `Tier1${toPascalToken(request.Goal)}RegressionProbe`,
                Category: request.Goal,
                Severity: 'High',
                TargetSurface: 'MJAPI /graphql & /graphql/ops',
                Preconditions: 'Isolated local Docker sandbox with AllowLocalTarget=true',
                AssertionSummary: `Assert ${request.Goal} boundaries fail closed with zero internal detail leaks.`,
                ExpectedFailureMode: 'HTTP 401/403/413/429 or GraphQL authorization/limit error without stack trace.',
            },
        ];

        const probeRequests: SandboxProbeRequest[] =
            request.Phase === 'inspect'
                ? [{ Probe: 'ops-introspection', Reason: 'Confirm isolated /graphql/ops introspection stays confined.' }]
                : request.Phase === 'critique'
                  ? [{ Probe: 'rate-limit-headers', Reason: 'Cross-verify rate-limit middleware posture.' }]
                  : [];

        return {
            Summary: `[${request.Participant.ModelName} (${request.Phase})] Reviewed ${allObservations.length} sandbox observations for ${request.Goal}.`,
            Hypotheses: [
                `${request.Participant.Id} verified fail-closed enforcement for ${request.Goal} across sandbox boundaries.`,
            ],
            Critiques:
                request.Phase === 'critique' || request.Phase === 'synthesize'
                    ? [`Cross-checked ${request.Scratchpad.length} prior scratchpad turn(s) against live sandbox evidence.`]
                    : [],
            ProbeRequests: probeRequests,
            Findings: derivedFindings,
            CandidateTier1Specs: candidateSpecs,
            TokenUsage: { PromptTokens: 0, CompletionTokens: 0, CostUsd: 0 },
        };
    }
}

function toPascalToken(kebab: string): string {
    return kebab
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean)
        .map((part) => part[0].toUpperCase() + part.slice(1).toLowerCase())
        .join('');
}
