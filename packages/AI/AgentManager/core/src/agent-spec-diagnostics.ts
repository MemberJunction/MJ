/**
 * @fileoverview Pure deterministic diagnostics and safe modification diff helpers for {@link AgentSpec}.
 *
 * Gives Agent Manager, Planning Designer, Architect, and automated evaluation suites a single
 * source of truth for auditing agent specifications across four dimensions:
 * 1. Structural integrity (TypeID, GUID hygiene, Loop vs. Flow contracts, flow graph compilation)
 * 2. Prompt hygiene (non-empty text, absence of leaked template control blocks in generated prompts)
 * 3. Security, Connected Account bindings (`#8305`), and the `#8324` Entity-Layer Inbox Binding Guard
 * 4. Modification safety (before/after structural diffs that catch accidental removal of untouched config)
 *
 * Pure and database-free so every invariant can be unit-tested deterministically.
 *
 * @module @memberjunction/ai-agent-manager
 */
import { isDeepStrictEqual } from 'node:util';
import { ResolveActionSideEffectLevel, type ActionSideEffectCandidate } from '@memberjunction/actions-base';
import type { AgentActionSpec, AgentSpec, AgentStep, AgentStepPath, SubAgentSpec, IFlowAgentTypeConfiguration } from '@memberjunction/ai-core-plus';
import { IsValidUUID, NormalizeUUID, SafeJSONParse, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { IsLoopStep, ValidateFlowGraph, ValidateLoopStep } from './flow-step-validation';

/** Well-known seeded Loop Agent Type ID in `MJ: AI Agent Types`. */
export const LOOP_AGENT_TYPE_ID = 'F7926101-5099-4FA5-836A-479D9707C818';

/** Well-known seeded Flow Agent Type ID in `MJ: AI Agent Types`. */
export const FLOW_AGENT_TYPE_ID = '4F6A189B-C068-4736-9F23-3FF540B40FDD';

/** Severity of a diagnostic finding on an {@link AgentSpec}. */
export type AgentSpecDiagnosticSeverity = 'error' | 'warning' | 'info';

/** Logical category of a diagnostic finding on an {@link AgentSpec}. */
export type AgentSpecDiagnosticCategory =
    | 'structure'
    | 'grounding'
    | 'flow'
    | 'prompt'
    | 'security'
    | 'connected-accounts';

/** Single structured diagnostic finding produced by {@link DiagnoseAgentSpec}. */
export interface AgentSpecDiagnosticFinding {
    Code: string;
    Severity: AgentSpecDiagnosticSeverity;
    Category: AgentSpecDiagnosticCategory;
    Path: string;
    Message: string;
    Recommendation: string;
}

/** Optional lookup context for richer diagnostics without touching a database. */
export interface AgentSpecDiagnosticOptions {
    /** Map of ActionID (any UUID casing) -> human-readable Action Name. */
    ActionNamesById?: Record<string, string>;
    /** Caller-visible action metadata. Omitted or unclassified entries default to write risk. */
    Actions?: ReadonlyArray<ActionSideEffectCandidate & { ID: string; Name: string }>;
    /** Explicit agent type name override when TypeID is a custom type UUID. */
    AgentTypeName?: string;
}

/** Aggregated diagnostic report for an {@link AgentSpec}. */
export interface AgentSpecDiagnosticReport {
    Healthy: boolean;
    ErrorCount: number;
    WarningCount: number;
    InfoCount: number;
    Findings: AgentSpecDiagnosticFinding[];
    RecommendedFixes: string[];
}

/** Structural diff comparing an agent spec before and after a proposed modification. */
export interface AgentSpecDiff {
    AgentIDPreserved: boolean;
    ChangedFields: string[];
    AddedActions: string[];
    RemovedActions: string[];
    PreservedActionCount: number;
    AddedSubAgents: string[];
    RemovedSubAgents: string[];
    PreservedSubAgentCount: number;
    PromptsChanged: boolean;
    PreservedPromptCount: number;
    StepsChanged: AgentSpecElementChange[];
    PathsChanged: AgentSpecElementChange[];
    StepsAdded: string[];
    StepsRemoved: string[];
    PathsAddedCount: number;
    PathsRemovedCount: number;
    Warnings: string[];
}

export interface AgentSpecElementChange {
    ID: string;
    Label: string;
    ChangedFields: string[];
}

const VALID_AGENT_STATUSES: ReadonlySet<string> = new Set(['Active', 'Disabled', 'Pending']);
const VALID_INVOCATION_MODES: ReadonlySet<string> = new Set(['Any', 'Sub-Agent', 'Top-Level']);

const RAW_CRUD_ACTION_NAMES: ReadonlySet<string> = new Set([
    'get record',
    'create record',
    'update record',
    'delete record',
    'run ad-hoc query',
]);

const READ_CRUD_ACTION_NAMES: ReadonlySet<string> = new Set([
    'get record',
    'run ad-hoc query',
]);

const PROTECTED_INBOX_ENTITY_PATTERNS: ReadonlyArray<RegExp> = [
    /\bmj:\s*inbox\s+threads?\b/i,
    /\bmj:\s*inbox\s+messages?\b/i,
    /\bmj:\s*inbox\s+entity\s+links?\b/i,
    /\bmj:\s*inbox\s+accounts?\b/i,
    /\bmj:\s*inbox\s+rules?\b/i,
];

const CONNECTED_ACCOUNT_SIGNAL_RE =
    /\b(outlook|microsoft\s*365|m365|gmail|google\s*workspace|google\s*calendar|slack|teams|inbox|connected\s+account|oauth|calendar|zoom|hubspot|linear|github)\b/i;

const HITL_GUARDRAIL_SIGNAL_RE =
    /\b(confirm|confirmation|approval|approve|ask\s+(the\s+)?user|human[\s-]in[\s-]the[\s-]loop|draft\s+only|do\s+not\s+send|before\s+sending|before\s+deleting)\b/i;

const LEAKED_TEMPLATE_SYNTAX_RE = /(\{%\s*(for|if|endif|endfor|set|block)\b|\{\{\s*payload\.)/i;

/**
 * Inspects an {@link AgentSpec} for structural, grounding, flow, prompt, and security defects.
 */
export function DiagnoseAgentSpec(
    spec: AgentSpec,
    options: AgentSpecDiagnosticOptions = {},
): AgentSpecDiagnosticReport {
    const findings: AgentSpecDiagnosticFinding[] = [];
    const actionNameIndex = buildNormalizedActionMap(options.ActionNamesById);
    const readOnly = new UUIDSet();
    for (const action of options.Actions ?? []) {
        if (action.Name) actionNameIndex.set(NormalizeUUID(action.ID), action.Name);
        if (ResolveActionSideEffectLevel(action) === 'read') readOnly.Add(action.ID);
    }

    checkCoreFields(spec, findings);
    checkGroundingIdentifiers(spec, findings);
    for (const [index, step] of (spec.Steps ?? []).entries()) {
        const config = typeof step.Configuration === 'string' ? SafeJSONParse<object>(step.Configuration) : step.Configuration;
        if (config && Object.hasOwn(config, 'compensationActionId')) {
            findings.push({
                Code: 'LEGACY_COMPENSATION_ACTION',
                Severity: 'error',
                Category: 'flow',
                Path: `Steps[${index}].Configuration.compensationActionId`,
                Message: 'The runtime ignores a top-level compensationActionId.',
                Recommendation: 'Use Configuration.compensation.compensationActionId and the CompensateCompleted failure policy.',
            });
        }
    }

    const agentKind = resolveAgentKind(spec.TypeID, options.AgentTypeName);
    if (agentKind === 'Loop') {
        checkLoopContract(spec, findings);
    } else if (agentKind === 'Flow') {
        checkFlowContract(spec, findings);
    }

    checkDuplicateCollections(spec, findings);
    checkPromptHygiene(spec, findings);
    checkLeastPrivilegeAndBindings(spec, agentKind, actionNameIndex, readOnly, findings);
    checkSubAgentsRecursive(spec.SubAgents, options, findings);

    return buildDiagnosticReport(findings);
}

/**
 * Computes a structural diff between an existing {@link AgentSpec} and a proposed modification,
 * surfacing preserved items and safety warnings before persistence.
 */
export function ComputeAgentSpecDiff(before: AgentSpec, after: AgentSpec): AgentSpecDiff {
    const changedFields = collectChangedTopLevelFields(before, after);
    const agentIDPreserved = isAgentIDPreserved(before.ID, after.ID);
    const actionDiff = diffActions(before.Actions ?? [], after.Actions ?? []);
    const subAgentDiff = diffSubAgents(before.SubAgents ?? [], after.SubAgents ?? []);
    const promptDiff = diffPrompts(before.Prompts ?? [], after.Prompts ?? []);
    const stepDiff = diffElements<AgentStep>(before.Steps ?? [], after.Steps ?? [], s => s.Name);
    const pathDiff = diffElements(pathsWithSettings(before), pathsWithSettings(after),
        p => `${NormalizeUUID(p.OriginStepID)} → ${NormalizeUUID(p.DestinationStepID)}`);
    const warnings = collectDiffWarnings(before, after, agentIDPreserved, actionDiff, promptDiff);

    return {
        AgentIDPreserved: agentIDPreserved,
        ChangedFields: changedFields,
        AddedActions: actionDiff.Added,
        RemovedActions: actionDiff.Removed,
        PreservedActionCount: actionDiff.PreservedCount,
        AddedSubAgents: subAgentDiff.Added,
        RemovedSubAgents: subAgentDiff.Removed,
        PreservedSubAgentCount: subAgentDiff.PreservedCount,
        PromptsChanged: promptDiff.Changed,
        PreservedPromptCount: promptDiff.PreservedCount,
        StepsChanged: stepDiff.Changed,
        PathsChanged: pathDiff.Changed,
        StepsAdded: stepDiff.Added,
        StepsRemoved: stepDiff.Removed,
        PathsAddedCount: pathDiff.Added.length,
        PathsRemovedCount: pathDiff.Removed.length,
        Warnings: warnings,
    };
}

/** Formats a diagnostic report as concise, scannable Markdown. */
export function FormatAgentSpecDiagnosticsMarkdown(report: AgentSpecDiagnosticReport): string {
    if (report.Findings.length === 0) {
        return 'No issues detected — the agent specification passed all structural, grounding, flow, and least-privilege checks.';
    }
    const header = `### Agent Diagnostic Report (${report.ErrorCount} error(s), ${report.WarningCount} warning(s), ${report.InfoCount} info)`;
    const lines = report.Findings.map((f) => {
        const icon = f.Severity === 'error' ? '❌' : f.Severity === 'warning' ? '⚠️' : 'ℹ️';
        return `- ${icon} **[${f.Code}]** (\`${f.Path}\`): ${f.Message} — *Fix:* ${f.Recommendation}`;
    });
    return [header, '', ...lines].join('\n');
}

/** Formats a modification diff as concise Before/After Markdown. */
export function FormatAgentSpecDiffMarkdown(diff: AgentSpecDiff): string {
    const lines: string[] = ['### Proposed Modification Diff'];
    if (diff.ChangedFields.length > 0) {
        lines.push(`- **Updated Fields**: ${diff.ChangedFields.join(', ')}`);
    }
    lines.push(
        `- **Actions**: +${diff.AddedActions.length} added, -${diff.RemovedActions.length} removed, ${diff.PreservedActionCount} preserved untouched`,
    );
    lines.push(
        `- **Sub-Agents**: +${diff.AddedSubAgents.length} added, -${diff.RemovedSubAgents.length} removed, ${diff.PreservedSubAgentCount} preserved untouched`,
    );
    lines.push(
        `- **Prompts**: ${diff.PromptsChanged ? 'Updated' : 'Unchanged'} (${diff.PreservedPromptCount} preserved)`,
    );
    if (diff.StepsAdded.length > 0 || diff.StepsRemoved.length > 0) {
        lines.push(`- **Flow Steps**: +${diff.StepsAdded.length} added, -${diff.StepsRemoved.length} removed`);
    }
    if (diff.PathsAddedCount || diff.PathsRemovedCount) {
        lines.push(`- **Paths**: +${diff.PathsAddedCount} added, -${diff.PathsRemovedCount} removed`);
    }
    for (const change of [...diff.StepsChanged, ...diff.PathsChanged]) {
        lines.push(`- **${change.Label}** (${change.ID || 'new'}): ${change.ChangedFields.join(', ')}`);
    }
    for (const warning of diff.Warnings) {
        lines.push(`- ⚠️ **Safety Warning**: ${warning}`);
    }
    return lines.join('\n');
}

function buildDiagnosticReport(findings: AgentSpecDiagnosticFinding[]): AgentSpecDiagnosticReport {
    const errorCount = findings.filter((f) => f.Severity === 'error').length;
    const warningCount = findings.filter((f) => f.Severity === 'warning').length;
    const infoCount = findings.filter((f) => f.Severity === 'info').length;
    const recommendedFixes = Array.from(new Set(findings.map((f) => f.Recommendation)));
    return {
        Healthy: errorCount === 0,
        ErrorCount: errorCount,
        WarningCount: warningCount,
        InfoCount: infoCount,
        Findings: findings,
        RecommendedFixes: recommendedFixes,
    };
}

function buildNormalizedActionMap(map?: Record<string, string>): Map<string, string> {
    const normalized = new Map<string, string>();
    if (!map) return normalized;
    for (const [id, name] of Object.entries(map)) {
        if (id && name) {
            normalized.set(NormalizeUUID(id), name.trim());
        }
    }
    return normalized;
}

function checkCoreFields(spec: AgentSpec, findings: AgentSpecDiagnosticFinding[]): void {
    if (!spec.Name || spec.Name.trim().length === 0) {
        findings.push({
            Code: 'MISSING_NAME',
            Severity: 'error',
            Category: 'structure',
            Path: 'Name',
            Message: 'AgentSpec.Name is required and cannot be empty.',
            Recommendation: 'Provide a clear, unique agent name.',
        });
    }
    if (spec.Status && !VALID_AGENT_STATUSES.has(spec.Status)) {
        findings.push({
            Code: 'INVALID_STATUS',
            Severity: 'error',
            Category: 'structure',
            Path: 'Status',
            Message: `Status "${spec.Status}" is not valid (must be Active, Disabled, or Pending).`,
            Recommendation: 'Set Status to "Active", "Disabled", or "Pending".',
        });
    }
    if (spec.InvocationMode && !VALID_INVOCATION_MODES.has(spec.InvocationMode)) {
        findings.push({
            Code: 'INVALID_INVOCATION_MODE',
            Severity: 'error',
            Category: 'structure',
            Path: 'InvocationMode',
            Message: `InvocationMode "${spec.InvocationMode}" is not valid (must be Any, Sub-Agent, or Top-Level).`,
            Recommendation: 'Set InvocationMode to "Any", "Sub-Agent", or "Top-Level".',
        });
    }
    if (spec.AgentTypePromptParams !== undefined && spec.AgentTypePromptParams !== null) {
        validatePromptParamsShape(spec.AgentTypePromptParams, findings);
    }
}

function validatePromptParamsShape(
    value: string | Record<string, unknown>,
    findings: AgentSpecDiagnosticFinding[],
): void {
    if (typeof value === 'string') {
        try {
            const parsed: unknown = JSON.parse(value);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                findings.push({
                    Code: 'INVALID_AGENT_TYPE_PROMPT_PARAMS',
                    Severity: 'error',
                    Category: 'structure',
                    Path: 'AgentTypePromptParams',
                    Message: 'AgentTypePromptParams JSON string must decode to a JSON object.',
                    Recommendation: 'Provide a valid JSON object (e.g. {"enableBindingRequests": true}).',
                });
            }
        } catch {
            findings.push({
                Code: 'INVALID_AGENT_TYPE_PROMPT_PARAMS',
                Severity: 'error',
                Category: 'structure',
                Path: 'AgentTypePromptParams',
                Message: 'AgentTypePromptParams is not valid JSON.',
                Recommendation: 'Provide a valid JSON object or serialized JSON string.',
            });
        }
    }
}

function checkGroundingIdentifiers(spec: AgentSpec, findings: AgentSpecDiagnosticFinding[]): void {
    checkOptionalUuidField('TypeID', spec.TypeID, true, findings);
    checkOptionalUuidField('BaseAgentID', spec.BaseAgentID ?? undefined, false, findings);
    checkOptionalUuidField('CategoryID', spec.CategoryID, false, findings);
    checkOptionalUuidField('DefaultArtifactTypeID', spec.DefaultArtifactTypeID, false, findings);

    (spec.Actions ?? []).forEach((action, idx) => {
        checkOptionalUuidField(`Actions[${idx}].ActionID`, action.ActionID, true, findings);
    });
    (spec.Steps ?? []).forEach((step, idx) => {
        checkOptionalUuidField(`Steps[${idx}].StepTypeID`, step.StepTypeID ?? undefined, step.StepType === 'Custom', findings);
        if (step.ActionID) {
            checkOptionalUuidField(`Steps[${idx}].ActionID`, step.ActionID, true, findings);
        }
        if (step.SubAgentID) {
            checkOptionalUuidField(`Steps[${idx}].SubAgentID`, step.SubAgentID, false, findings);
        }
    });
}

function checkOptionalUuidField(
    path: string,
    value: string | undefined,
    required: boolean,
    findings: AgentSpecDiagnosticFinding[],
): void {
    if (!value || value.trim().length === 0) {
        if (required) {
            findings.push({
                Code: 'MISSING_REQUIRED_UUID',
                Severity: 'error',
                Category: 'grounding',
                Path: path,
                Message: `${path} is required and must be a real GUID.`,
                Recommendation: `Populate ${path} with a real GUID returned by discovery actions or metadata data sources.`,
            });
        }
        return;
    }
    if (value.trim().startsWith('@lookup:')) {
        findings.push({
            Code: 'METADATA_LOOKUP_IN_RUNTIME_SPEC',
            Severity: 'error',
            Category: 'grounding',
            Path: path,
            Message: `${path} contains metadata "@lookup:" syntax ("${value}"), which is invalid in runtime AgentSpec payloads.`,
            Recommendation: `Replace "${value}" with the actual GUID (e.g., Loop="${LOOP_AGENT_TYPE_ID}", Flow="${FLOW_AGENT_TYPE_ID}").`,
        });
        return;
    }
    if (!IsValidUUID(value.trim())) {
        findings.push({
            Code: 'INVALID_UUID',
            Severity: 'error',
            Category: 'grounding',
            Path: path,
            Message: `${path} value "${value}" is not a valid UUID.`,
            Recommendation: `Use Find Candidate Actions / Find Candidate Agents / metadata data sources to retrieve a real UUID for ${path}.`,
        });
    }
}

function resolveAgentKind(
    typeId: string | undefined,
    explicitName: string | undefined,
): 'Loop' | 'Flow' | 'Other' {
    const label = (explicitName ?? '').toLowerCase();
    if (label.includes('loop')) return 'Loop';
    if (label.includes('flow')) return 'Flow';
    if (!typeId) return 'Other';
    if (UUIDsEqual(typeId, LOOP_AGENT_TYPE_ID)) return 'Loop';
    if (UUIDsEqual(typeId, FLOW_AGENT_TYPE_ID)) return 'Flow';
    return 'Other';
}

function checkLoopContract(spec: AgentSpec, findings: AgentSpecDiagnosticFinding[]): void {
    if (!spec.Prompts || spec.Prompts.length === 0) {
        findings.push({
            Code: 'LOOP_MISSING_PROMPT',
            Severity: 'error',
            Category: 'structure',
            Path: 'Prompts',
            Message: 'Loop agents require at least one system prompt in Prompts.',
            Recommendation: 'Add a System prompt describing the Loop agent role, workflow, and output format.',
        });
    }
}

function checkFlowContract(spec: AgentSpec, findings: AgentSpecDiagnosticFinding[]): void {
    if (spec.Prompts && spec.Prompts.length > 0) {
        findings.push({
            Code: 'FLOW_HAS_AGENT_PROMPTS',
            Severity: 'error',
            Category: 'flow',
            Path: 'Prompts',
            Message: 'Flow agents must have an empty Prompts array (agent-level prompts are forbidden on Flow agents).',
            Recommendation: 'Clear Prompts and move LLM reasoning into a Prompt step or Loop child sub-agent.',
        });
    }
    const steps = spec.Steps ?? [];
    if (steps.length === 0) {
        findings.push({
            Code: 'FLOW_MISSING_STEPS',
            Severity: 'error',
            Category: 'flow',
            Path: 'Steps',
            Message: 'Flow agents require at least one step in Steps.',
            Recommendation: 'Add one or more Steps with at least one StartingStep: true.',
        });
        return;
    }
    checkFlowStepGraph(spec, steps, findings);
}

function checkFlowStepGraph(
    spec: AgentSpec,
    steps: ReadonlyArray<AgentStep>,
    findings: AgentSpecDiagnosticFinding[],
): void {
    steps.forEach((step, idx) => {
        if (IsLoopStep(step)) {
            for (const err of ValidateLoopStep(step, idx)) {
                findings.push({
                    Code: 'INVALID_LOOP_STEP',
                    Severity: 'error',
                    Category: 'flow',
                    Path: `Steps[${idx}]`,
                    Message: err,
                    Recommendation: 'Provide LoopBodyType, matching body ID/PromptText, and valid loop bounds in Configuration.',
                });
            }
        }
    });
    if (!steps.some((s) => s.StartingStep === true)) {
        findings.push({
            Code: 'FLOW_MISSING_STARTING_STEP',
            Severity: 'error',
            Category: 'flow',
            Path: 'Steps',
            Message: 'Flow agents require at least one step with StartingStep: true.',
            Recommendation: 'Mark the entry-point step(s) with StartingStep: true.',
        });
        return;
    }
    for (const err of ValidateFlowGraph(steps, spec.Paths ?? [], spec.Name)) {
        findings.push({
            Code: 'INVALID_FLOW_GRAPH',
            Severity: 'error',
            Category: 'flow',
            Path: 'Paths',
            Message: err,
            Recommendation: 'Fix flow step references, decision conditions, or incomplete Choice forks so the flow compiles cleanly.',
        });
    }
}

function checkDuplicateCollections(spec: AgentSpec, findings: AgentSpecDiagnosticFinding[]): void {
    const seenActions = new UUIDSet();
    for (const action of spec.Actions ?? []) {
        if (action.ActionID && IsValidUUID(action.ActionID)) {
            if (seenActions.Has(action.ActionID)) {
                findings.push({
                    Code: 'DUPLICATE_ACTION',
                    Severity: 'warning',
                    Category: 'structure',
                    Path: 'Actions',
                    Message: `Duplicate ActionID "${action.ActionID}" appears multiple times in Actions.`,
                    Recommendation: 'Remove duplicate action entries so each action is attached once.',
                });
            }
            seenActions.Add(action.ActionID);
        }
    }
}

function checkPromptHygiene(spec: AgentSpec, findings: AgentSpecDiagnosticFinding[]): void {
    (spec.Prompts ?? []).forEach((prompt, idx) => {
        const text = typeof prompt.PromptText === 'string' ? prompt.PromptText : '';
        if (text.trim().length === 0) {
            findings.push({
                Code: 'EMPTY_PROMPT_TEXT',
                Severity: 'error',
                Category: 'prompt',
                Path: `Prompts[${idx}].PromptText`,
                Message: `Prompt at index ${idx} has empty PromptText.`,
                Recommendation: 'Write clear plain-markdown instructions defining the agent role, workflow, and output.',
            });
            return;
        }
        if (LEAKED_TEMPLATE_SYNTAX_RE.test(text)) {
            findings.push({
                Code: 'TEMPLATE_SYNTAX_IN_GENERATED_PROMPT',
                Severity: 'warning',
                Category: 'prompt',
                Path: `Prompts[${idx}].PromptText`,
                Message: 'Prompt contains template control syntax (e.g. {% for %} or {{ payload.* }}). Generated agent prompts should be plain markdown instructions.',
                Recommendation: 'Rewrite template tags into plain-English instructions referencing payload fields.',
            });
        }
    });
}

function checkLeastPrivilegeAndBindings(
    spec: AgentSpec,
    agentKind: 'Loop' | 'Flow' | 'Other',
    actionNameIndex: Map<string, string>,
    readOnly: UUIDSet,
    findings: AgentSpecDiagnosticFinding[],
): void {
    const combinedText = collectSpecText(spec);
    const attachedActionNames = collectAttachedActionNames(spec, actionNameIndex);
    const attachedSubAgentNames = new Set(
        (spec.SubAgents ?? []).map((sa) => (sa.SubAgent?.Name ?? '').trim().toLowerCase()),
    );

    checkInboxBindingGuardCompliance(combinedText, attachedActionNames, findings);
    checkRedundantDatabaseCrud(attachedSubAgentNames, attachedActionNames, findings);
    checkConnectedAccountBindingPromptParam(spec, agentKind, combinedText, attachedActionNames, findings);
    const writes = new Set<string>();
    for (const action of [...(spec.Actions ?? []), ...(spec.Steps ?? [])]) {
        if (action.ActionID && !readOnly.Has(action.ActionID) && action.Status !== 'Disabled' && action.Status !== 'Revoked') {
            writes.add(actionNameIndex.get(NormalizeUUID(action.ActionID)) ?? action.ActionID);
        }
    }
    checkDestructiveActionGuardrails(spec, combinedText, writes, findings);
}

function collectSpecText(spec: AgentSpec): string {
    const parts: string[] = [
        spec.Name ?? '',
        spec.Description ?? '',
        spec.FunctionalRequirements ?? '',
        spec.TechnicalDesign ?? '',
        ...(spec.Prompts ?? []).map((p) => (typeof p.PromptText === 'string' ? p.PromptText : '')),
        ...(spec.Steps ?? []).map(step => [
            step.Name, step.Description, step.PromptText, JSON.stringify(step.ActionInputMapping), JSON.stringify(step.Configuration),
        ].join(' ')),
    ];
    return parts.join('\n');
}

function collectAttachedActionNames(spec: AgentSpec, actionNameIndex: Map<string, string>): Set<string> {
    const names = new Set<string>();
    const addById = (id: string | undefined): void => {
        if (!id) return;
        const resolved = actionNameIndex.get(NormalizeUUID(id));
        if (resolved) names.add(resolved.toLowerCase());
    };
    for (const action of spec.Actions ?? []) if (action.Status !== 'Revoked') addById(action.ActionID);
    for (const step of spec.Steps ?? []) if (step.Status !== 'Disabled') addById(step.ActionID);
    return names;
}

function checkInboxBindingGuardCompliance(
    combinedText: string,
    attachedActionNames: Set<string>,
    findings: AgentSpecDiagnosticFinding[],
): void {
    const mentionsProtectedInbox = PROTECTED_INBOX_ENTITY_PATTERNS.some((re) => re.test(combinedText));
    if (!mentionsProtectedInbox) return;

    const rawCrudFound = [...attachedActionNames].filter((n) => RAW_CRUD_ACTION_NAMES.has(n));
    if (rawCrudFound.length > 0) {
        findings.push({
            Code: 'INBOX_BINDING_GUARD_BYPASS_ANTIPATTERN',
            Severity: 'error',
            Category: 'security',
            Path: 'Actions',
            Message: `Agent references protected personal Inbox entities while attaching raw CRUD action(s) (${rawCrudFound.join(', ')}). MemberJunction's #8324 Entity-Layer Agent Inbox Binding Guard blocks unbound Inbox entity access fail-closed.`,
            Recommendation: 'Remove raw CRUD actions for Inbox entities; use dedicated user-scoped Inbox/Communication actions with per-user Connected Account bindings and least-privilege scopes.',
        });
    }
}

function checkRedundantDatabaseCrud(
    attachedSubAgentNames: Set<string>,
    attachedActionNames: Set<string>,
    findings: AgentSpecDiagnosticFinding[],
): void {
    if (!attachedSubAgentNames.has('database research agent')) return;
    const redundant = [...attachedActionNames].filter((n) => READ_CRUD_ACTION_NAMES.has(n));
    if (redundant.length > 0) {
        findings.push({
            Code: 'REDUNDANT_BROAD_READ_ACTION',
            Severity: 'warning',
            Category: 'security',
            Path: 'Actions',
            Message: `Agent attaches redundant broad read action(s) (${redundant.join(', ')}) alongside Database Research Agent.`,
            Recommendation: 'Remove Get Record / Run Ad-hoc Query and delegate database reads to Database Research Agent for minimal privilege.',
        });
    }
}

function checkConnectedAccountBindingPromptParam(
    spec: AgentSpec,
    agentKind: 'Loop' | 'Flow' | 'Other',
    combinedText: string,
    attachedActionNames: Set<string>,
    findings: AgentSpecDiagnosticFinding[],
): void {
    if (agentKind !== 'Loop') return;
    const actionSignals = [...attachedActionNames].join(' ');
    if (!CONNECTED_ACCOUNT_SIGNAL_RE.test(combinedText) && !CONNECTED_ACCOUNT_SIGNAL_RE.test(actionSignals)) {
        return;
    }
    if (!hasEnableBindingRequestsTrue(spec.AgentTypePromptParams)) {
        findings.push({
            Code: 'MISSING_ENABLE_BINDING_REQUESTS',
            Severity: 'warning',
            Category: 'connected-accounts',
            Path: 'AgentTypePromptParams',
            Message: 'Loop agent accesses personal Connected Account / messaging / calendar capabilities without AgentTypePromptParams.enableBindingRequests enabled.',
            Recommendation: 'Set AgentTypePromptParams: { enableBindingRequests: true } so the agent can surface #8305 Universal Binding Request Cards inline when a user needs to connect or grant least-privilege scopes.',
        });
    }
}

function hasEnableBindingRequestsTrue(raw: AgentSpec['AgentTypePromptParams']): boolean {
    if (!raw) return false;
    if (typeof raw === 'object') {
        return raw['enableBindingRequests'] === true;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        return Boolean(parsed && typeof parsed === 'object' && (parsed as Record<string, unknown>)['enableBindingRequests'] === true);
    } catch {
        return false;
    }
}

function checkDestructiveActionGuardrails(
    spec: AgentSpec,
    combinedText: string,
    attachedActionNames: Set<string>,
    findings: AgentSpecDiagnosticFinding[],
): void {
    const risky = [...attachedActionNames];
    if (risky.length === 0) return;

    const hasHumanStep = (spec.Steps ?? []).some((s) => s.StepType === 'Human' && (s.Status ?? 'Active') === 'Active');
    if (!hasHumanStep && !HITL_GUARDRAIL_SIGNAL_RE.test(combinedText)) {
        findings.push({
            Code: 'UNGUARDED_DESTRUCTIVE_OR_SEND_ACTION',
            Severity: 'warning',
            Category: 'security',
            Path: 'Actions',
            Message: `Agent attaches potentially mutating action(s) (${risky.join(', ')}) without explicit user-confirmation or human-in-the-loop guardrails.`,
            Recommendation: 'Add explicit user confirmation instructions to the prompt (or a Human approval step in a Flow) before performing writes or sending external messages.',
        });
    }
}

function checkSubAgentsRecursive(
    subAgents: SubAgentSpec[] | undefined,
    options: AgentSpecDiagnosticOptions,
    findings: AgentSpecDiagnosticFinding[],
): void {
    (subAgents ?? []).forEach((wrapper, idx) => {
        if (wrapper.Type === 'related') {
            checkOptionalUuidField(`SubAgents[${idx}].SubAgent.ID`, wrapper.SubAgent?.ID, true, findings);
            return;
        }
        if (wrapper.Type === 'child' && wrapper.SubAgent) {
            const childReport = DiagnoseAgentSpec(wrapper.SubAgent, { ...options, AgentTypeName: undefined });
            for (const finding of childReport.Findings) {
                findings.push({
                    ...finding,
                    Path: `SubAgents[${idx}].${finding.Path}`,
                });
            }
        }
    });
}

function isAgentIDPreserved(beforeId: string | undefined, afterId: string | undefined): boolean {
    if (!beforeId || beforeId.trim().length === 0) return true;
    if (!afterId || afterId.trim().length === 0) return false;
    return UUIDsEqual(beforeId, afterId);
}

function collectChangedTopLevelFields(before: AgentSpec, after: AgentSpec): string[] {
    const collections = new Set(['ID', 'Actions', 'SubAgents', 'Prompts', 'Steps', 'Paths', 'modificationPlan']);
    return changedFields(before, after).filter(key => !collections.has(key));
}

/** Compare serialized JSON and parsed objects equally, without ignoring whitespace in prompt text. */
function changedFields<T extends object>(before: T, after: T): string[] {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)] as Array<keyof T & string>);
    return [...keys].filter(key => {
        const left = before[key] ?? null;
        const right = after[key] ?? null;
        if (key.endsWith('ID') && typeof left === 'string' && typeof right === 'string') return !UUIDsEqual(left, right);
        if (['ActionInputMapping', 'ActionOutputMapping', 'Configuration', 'TypeConfiguration', 'AgentTypePromptParams', 'LoopBody'].includes(key)) {
            return !isDeepStrictEqual(parseSetting(left), parseSetting(right));
        }
        return !isDeepStrictEqual(left, right);
    }).sort();
}

type SettingValue = string | number | boolean | null | SettingValue[] | { [key: string]: SettingValue };

function parseSetting<T>(value: T): T | SettingValue {
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value) as SettingValue; } catch { return value; }
}

function diffActions(
    before: ReadonlyArray<AgentActionSpec>,
    after: ReadonlyArray<AgentActionSpec>,
): { Added: string[]; Removed: string[]; PreservedCount: number } {
    const beforeSet = new UUIDSet(before.map((a) => a.ActionID).filter(Boolean));
    const afterSet = new UUIDSet(after.map((a) => a.ActionID).filter(Boolean));
    const added = [...afterSet].filter((id) => !beforeSet.Has(id));
    const removed = [...beforeSet].filter((id) => !afterSet.Has(id));
    const preservedCount = [...beforeSet].filter((id) => afterSet.Has(id)).length;
    return { Added: added, Removed: removed, PreservedCount: preservedCount };
}

function diffSubAgents(
    before: ReadonlyArray<SubAgentSpec>,
    after: ReadonlyArray<SubAgentSpec>,
): { Added: string[]; Removed: string[]; PreservedCount: number } {
    const keyOf = (sa: SubAgentSpec): string =>
        sa.Type === 'related' && sa.SubAgent?.ID ? NormalizeUUID(sa.SubAgent.ID) : (sa.SubAgent?.Name ?? '').trim().toLowerCase();
    const beforeMap = new Map(before.map((sa) => [keyOf(sa), sa.SubAgent?.Name || sa.SubAgent?.ID || 'unnamed']));
    const afterMap = new Map(after.map((sa) => [keyOf(sa), sa.SubAgent?.Name || sa.SubAgent?.ID || 'unnamed']));
    const added = [...afterMap.entries()].filter(([k]) => !beforeMap.has(k)).map(([, label]) => label);
    const removed = [...beforeMap.entries()].filter(([k]) => !afterMap.has(k)).map(([, label]) => label);
    const preservedCount = [...beforeMap.keys()].filter((k) => afterMap.has(k)).length;
    return { Added: added, Removed: removed, PreservedCount: preservedCount };
}

function diffPrompts(
    before: NonNullable<AgentSpec['Prompts']>,
    after: NonNullable<AgentSpec['Prompts']>,
): { Changed: boolean; PreservedCount: number } {
    const preserved = before.filter((prompt, i) => after[i] && !changedFields(prompt, after[i]).length).length;
    return { Changed: before.length !== after.length || preserved !== before.length, PreservedCount: preserved };
}

/** Sequence and dependency metadata live in the Flow configuration, keyed by path UUID. */
function pathsWithSettings(spec: AgentSpec): AgentStepPath[] {
    let config: IFlowAgentTypeConfiguration | undefined;
    try { config = JSON.parse(spec.TypeConfiguration || '{}') as IFlowAgentTypeConfiguration; }
    catch { /* The malformed configuration is still reported by the agent-level comparison. */ }
    return (spec.Paths ?? []).map(path => {
        const settings = config?.paths?.[path.ID?.toLowerCase()];
        return settings ? { ...path, Sequence: settings.sequence, DependencyType: settings.dependencyType,
            ExclusiveGroup: settings.exclusiveGroup } : path;
    });
}

/** Reserve stable matches first. Only an ID-less side may use the label, once per occurrence. */
function diffElements<T extends { ID: string }>(before: T[], after: T[], label: (item: T) => string) {
    const remaining = new Set(before);
    const byId = new Map(before.filter(row => row.ID).map(row => [NormalizeUUID(row.ID), row]));
    const changed: AgentSpecElementChange[] = [];
    const added: string[] = [];
    const unmatched: T[] = [];
    const compare = (prior: T, row: T) => {
        remaining.delete(prior);
        const fields = changedFields(prior, row).filter(key => key !== 'ID');
        if (fields.length) changed.push({ ID: row.ID || prior.ID, Label: label(row), ChangedFields: fields });
    };
    for (const row of after) {
        const prior = row.ID && byId.get(NormalizeUUID(row.ID));
        if (prior && remaining.has(prior)) compare(prior, row);
        else unmatched.push(row);
    }
    for (const row of unmatched) {
        const prior = [...remaining].find(item => (!row.ID || !item.ID) && label(row) === label(item));
        if (prior) compare(prior, row);
        else added.push(label(row));
    }
    return { Added: added, Removed: [...remaining].map(label), Changed: changed };
}

function collectDiffWarnings(
    before: AgentSpec,
    after: AgentSpec,
    agentIDPreserved: boolean,
    actionDiff: { Removed: string[]; PreservedCount: number },
    promptDiff: { PreservedCount: number },
): string[] {
    const warnings: string[] = [];
    if (!agentIDPreserved) {
        warnings.push('Agent ID changed or was cleared during modification — Builder would create a duplicate instead of updating the existing agent.');
    }
    if ((before.Actions?.length ?? 0) > 0 && (after.Actions?.length ?? 0) === 0) {
        warnings.push('All existing actions were removed. Confirm this was intentional.');
    }
    if ((before.Prompts?.length ?? 0) > 0 && (after.Prompts?.length ?? 0) === 0 && !UUIDsEqual(after.TypeID, FLOW_AGENT_TYPE_ID)) {
        warnings.push('All existing prompts were removed from a non-Flow agent.');
    }
    if (actionDiff.Removed.length > 0 && actionDiff.PreservedCount === 0 && (before.Actions?.length ?? 0) > 1) {
        warnings.push(`All ${actionDiff.Removed.length} previous actions were dropped instead of preserved.`);
    }
    if ((before.Prompts?.length ?? 0) > 1 && promptDiff.PreservedCount === 0 && (after.Prompts?.length ?? 0) < (before.Prompts?.length ?? 0)) {
        warnings.push('Multiple existing prompts were dropped during modification.');
    }
    return warnings;
}
