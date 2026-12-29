import {
    MJActionEntity,
    MJAIAgentEntity,
    MJAIAgentSkillEntity,
    MJAISkillActionEntity,
    MJAISkillEntity,
    MJAISkillSubAgentEntity,
} from '@memberjunction/core-entities';
import { IndexByUUID, UUIDsEqual } from '@memberjunction/global';
import type { RecordPreviewFieldItem } from '@memberjunction/ng-base-forms';

/** Stable section keys for `MJ: AI Skills` form panels. */
export const AI_SKILL_SECTION_KEYS = {
    Overview: 'aiSkillOverview',
    Instructions: 'aiSkillInstructions',
    Actions: 'aiSkillActions',
    Agents: 'aiSkillAgents',
    Sharing: 'aiSkillSharing',
} as const;

export const DEFAULT_SKILL_ICON = 'fa-solid fa-wand-magic-sparkles';
export const DEFAULT_SKILL_SNIPPET_MAX_LENGTH = 180; // Crisp 2-3 line hovercard preview snippet
const APPROX_CHARS_PER_TOKEN = 4; // Standard English prose heuristic (~4 chars per LLM token)

export interface SkillLinkedActionSummary {
    LinkID: string;
    ActionID: string;
    Name: string;
    Description: string | null;
    Status: MJActionEntity['Status'] | string | null;
    IconClass: string;
    Category: string | null;
}

export interface SkillBoundAgentSummary {
    LinkID: string;
    AgentID: string;
    Name: string;
    Description: string | null;
    Status: MJAIAgentEntity['Status'] | string | null;
    AcceptsSkills: MJAIAgentEntity['AcceptsSkills'] | string | null;
    SkillActivationMode: MJAIAgentEntity['SkillActivationMode'] | string | null;
    IconClass: string;
    LogoURL: string | null;
    Category: string | null;
}

export interface SkillSubAgentSummary {
    LinkID: string;
    SubAgentID: string;
    Name: string;
    Description: string | null;
    Status: MJAIAgentEntity['Status'] | string | null;
    IconClass: string;
    LogoURL: string | null;
}

export interface SkillInstructionMetrics {
    CharCount: number;
    WordCount: number;
    LineCount: number;
    ApproxTokens: number;
}

export interface SkillPreviewSnapshot {
    ID: string;
    Name: string;
    Description: string | null;
    Status: MJAISkillEntity['Status'] | string | null;
    Category: string | null;
    ActivationMode: MJAISkillEntity['ActivationMode'] | string | null;
    ActivationScope: MJAISkillEntity['ActivationScope'] | string | null;
    SearchScopeAccess: MJAISkillEntity['SearchScopeAccess'] | string | null;
    IconClass: string | null;
    IsCanonical: boolean;
    LinkedActionCount: number;
    BoundAgentCount: number;
    SubAgentCount: number;
}

/** Returns the skill's configured Font Awesome icon class or the default wand-magic-sparkles icon. */
export function DefaultSkillIcon(iconClass?: string | null): string {
    const trimmed = iconClass?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_SKILL_ICON;
}

/** Formats `ActivationMode` for display badges and hovercards. */
export function FormatActivationModeLabel(mode: MJAISkillEntity['ActivationMode'] | string | null | undefined): string {
    switch (mode) {
        case 'Auto':
            return 'Auto (Agent + User)';
        case 'RequestedOnly':
            return 'Requested Only (/skill)';
        default:
            return mode ? String(mode) : 'Requested Only (/skill)';
    }
}

/** Formats `ActivationScope` for display badges and hovercards. */
export function FormatActivationScopeLabel(scope: MJAISkillEntity['ActivationScope'] | string | null | undefined): string {
    switch (scope) {
        case 'Conversation':
            return 'Conversation';
        case 'Run':
            return 'Single Run';
        default:
            return scope ? String(scope) : 'Single Run';
    }
}

/** Formats `SearchScopeAccess` for display chips and provenance summaries. */
export function FormatSearchScopeAccessLabel(access: MJAISkillEntity['SearchScopeAccess'] | string | null | undefined): string {
    switch (access) {
        case 'All':
            return 'All Active Scopes';
        case 'Assigned':
            return 'Assigned Scopes Only';
        case 'None':
        case null:
        case undefined:
            return 'None';
        default:
            return String(access);
    }
}

/** Produces a clean single-paragraph description snippet capped at `maxLength` characters. */
export function BuildSkillSnippet(description: string | null | undefined, maxLength = DEFAULT_SKILL_SNIPPET_MAX_LENGTH): string {
    const normalized = (description ?? '').replace(/\s+/g, ' ').trim();
    if (!normalized) {
        return '';
    }
    if (normalized.length <= maxLength) {
        return normalized;
    }
    const sliced = normalized.slice(0, Math.max(1, maxLength - 1));
    const lastSpace = sliced.lastIndexOf(' ');
    const cutoff = lastSpace > Math.floor(maxLength * 0.6) ? lastSpace : sliced.length;
    return `${sliced.slice(0, cutoff).trimEnd()}…`;
}

/** Computes character, word, line, and approximate LLM token counts for a skill's instructions. */
export function ComputeInstructionMetrics(instructions: string | null | undefined): SkillInstructionMetrics {
    const raw = instructions ?? '';
    const trimmed = raw.trim();
    if (!trimmed) {
        return { CharCount: 0, WordCount: 0, LineCount: 0, ApproxTokens: 0 };
    }
    const words = trimmed.split(/\s+/).filter((w) => w.length > 0).length;
    const lines = raw.split(/\r?\n/).length;
    const approxTokens = Math.max(1, Math.ceil(trimmed.length / APPROX_CHARS_PER_TOKEN));
    return {
        CharCount: trimmed.length,
        WordCount: words,
        LineCount: lines,
        ApproxTokens: approxTokens,
    };
}

/** Formats a singular/plural count string (e.g., `1 action`, `3 actions`). */
export function FormatCountLabel(count: number, singular: string, plural?: string): string {
    const label = count === 1 ? singular : (plural ?? `${singular}s`);
    return `${count} ${label}`;
}

/** Resolves linked actions for a skill using O(1) UUID-indexed lookups. */
export function ResolveSkillLinkedActions(
    skillId: string,
    skillActions: ReadonlyArray<Pick<MJAISkillActionEntity, 'ID' | 'SkillID' | 'ActionID' | 'Action'>>,
    allActions: ReadonlyArray<Pick<MJActionEntity, 'ID' | 'Name' | 'Description' | 'Status' | 'IconClass' | 'Category'>>,
): SkillLinkedActionSummary[] {
    if (!skillId) return [];
    const actionsById = IndexByUUID(allActions, (a) => a.ID);
    const items: SkillLinkedActionSummary[] = [];

    for (const link of skillActions) {
        if (!UUIDsEqual(link.SkillID, skillId)) continue;
        const action = actionsById.Get(link.ActionID);
        items.push({
            LinkID: link.ID,
            ActionID: link.ActionID,
            Name: action?.Name || link.Action || 'Unnamed Action',
            Description: action?.Description ?? null,
            Status: action?.Status ?? null,
            IconClass: action?.IconClass?.trim() || 'fa-solid fa-bolt',
            Category: action?.Category ?? null,
        });
    }

    return items.sort((a, b) => a.Name.localeCompare(b.Name));
}

/** Resolves AI Agents bound to a skill using O(1) UUID-indexed lookups. */
export function ResolveSkillBoundAgents(
    skillId: string,
    agentSkills: ReadonlyArray<Pick<MJAIAgentSkillEntity, 'ID' | 'SkillID' | 'AgentID' | 'Agent'>>,
    allAgents: ReadonlyArray<Pick<MJAIAgentEntity, 'ID' | 'Name' | 'Description' | 'Status' | 'AcceptsSkills' | 'SkillActivationMode' | 'IconClass' | 'LogoURL' | 'Category'>>,
): SkillBoundAgentSummary[] {
    if (!skillId) return [];
    const agentsById = IndexByUUID(allAgents, (a) => a.ID);
    const items: SkillBoundAgentSummary[] = [];

    for (const link of agentSkills) {
        if (!UUIDsEqual(link.SkillID, skillId)) continue;
        const agent = agentsById.Get(link.AgentID);
        items.push({
            LinkID: link.ID,
            AgentID: link.AgentID,
            Name: agent?.Name || link.Agent || 'Unnamed Agent',
            Description: agent?.Description ?? null,
            Status: agent?.Status ?? null,
            AcceptsSkills: agent?.AcceptsSkills ?? null,
            SkillActivationMode: agent?.SkillActivationMode ?? null,
            IconClass: agent?.IconClass?.trim() || 'fa-solid fa-robot',
            LogoURL: agent?.LogoURL?.trim() || null,
            Category: agent?.Category ?? null,
        });
    }

    return items.sort((a, b) => a.Name.localeCompare(b.Name));
}

/** Resolves sub-agents granted by a skill using O(1) UUID-indexed lookups. */
export function ResolveSkillSubAgents(
    skillId: string,
    skillSubAgents: ReadonlyArray<Pick<MJAISkillSubAgentEntity, 'ID' | 'SkillID' | 'SubAgentID' | 'SubAgent'>>,
    allAgents: ReadonlyArray<Pick<MJAIAgentEntity, 'ID' | 'Name' | 'Description' | 'Status' | 'IconClass' | 'LogoURL'>>,
): SkillSubAgentSummary[] {
    if (!skillId) return [];
    const agentsById = IndexByUUID(allAgents, (a) => a.ID);
    const items: SkillSubAgentSummary[] = [];

    for (const link of skillSubAgents) {
        if (!UUIDsEqual(link.SkillID, skillId)) continue;
        const subAgent = agentsById.Get(link.SubAgentID);
        items.push({
            LinkID: link.ID,
            SubAgentID: link.SubAgentID,
            Name: subAgent?.Name || link.SubAgent || 'Unnamed Sub-Agent',
            Description: subAgent?.Description ?? null,
            Status: subAgent?.Status ?? null,
            IconClass: subAgent?.IconClass?.trim() || 'fa-solid fa-network-wired',
            LogoURL: subAgent?.LogoURL?.trim() || null,
        });
    }

    return items.sort((a, b) => a.Name.localeCompare(b.Name));
}

/** Builds structured summary fields for the `MJ: AI Skills` hovercard popover. */
export function BuildSkillPreviewSummaryFields(snapshot: SkillPreviewSnapshot): RecordPreviewFieldItem[] {
    const fields: RecordPreviewFieldItem[] = [
        {
            FieldName: 'ActivationMode',
            Label: 'Activation Mode',
            Value: FormatActivationModeLabel(snapshot.ActivationMode),
            IsStatusField: false,
            IsEditable: false,
        },
        {
            FieldName: 'Category',
            Label: 'Category',
            Value: snapshot.Category?.trim() || 'Uncategorized',
            IsStatusField: false,
            IsEditable: false,
        },
        {
            FieldName: 'LinkedActions',
            Label: 'Linked Actions',
            Value: FormatCountLabel(snapshot.LinkedActionCount, 'action'),
            IsStatusField: false,
            IsEditable: false,
        },
        {
            FieldName: 'BoundAgents',
            Label: 'Bound Agents',
            Value: FormatCountLabel(snapshot.BoundAgentCount, 'agent'),
            IsStatusField: false,
            IsEditable: false,
        },
    ];

    if (snapshot.SubAgentCount > 0) {
        fields.push({
            FieldName: 'SubAgents',
            Label: 'Sub-Agents',
            Value: FormatCountLabel(snapshot.SubAgentCount, 'sub-agent'),
            IsStatusField: false,
            IsEditable: false,
        });
        fields.push({
            FieldName: 'ActivationScope',
            Label: 'Activation Scope',
            Value: FormatActivationScopeLabel(snapshot.ActivationScope),
            IsStatusField: false,
            IsEditable: false,
        });
    }

    const snippet = BuildSkillSnippet(snapshot.Description);
    if (snippet) {
        fields.push({
            FieldName: 'Description',
            Label: 'Description',
            Value: snippet,
            IsStatusField: false,
            IsWide: true,
            IsEditable: false,
        });
    }

    return fields;
}
