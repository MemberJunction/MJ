import { describe, it, expect } from 'vitest';
import {
    BuildSkillPreviewSummaryFields,
    BuildSkillSnippet,
    ComputeInstructionMetrics,
    DEFAULT_SKILL_ICON,
    DefaultSkillIcon,
    FormatActivationModeLabel,
    FormatActivationScopeLabel,
    FormatCountLabel,
    FormatSearchScopeAccessLabel,
    ResolveSkillBoundAgents,
    ResolveSkillLinkedActions,
    ResolveSkillSubAgents,
} from './ai-skill-form-helpers';

describe('ai-skill-form-helpers', () => {
    it('returns configured icon or default wand icon', () => {
        expect(DefaultSkillIcon('fa-solid fa-envelope')).toBe('fa-solid fa-envelope');
        expect(DefaultSkillIcon('   ')).toBe(DEFAULT_SKILL_ICON);
        expect(DefaultSkillIcon(null)).toBe(DEFAULT_SKILL_ICON);
    });

    it('formats activation mode, scope, and search scope access labels', () => {
        expect(FormatActivationModeLabel('Auto')).toBe('Auto (Agent + User)');
        expect(FormatActivationModeLabel('RequestedOnly')).toBe('Requested Only (/skill)');
        expect(FormatActivationScopeLabel('Conversation')).toBe('Conversation');
        expect(FormatActivationScopeLabel('Run')).toBe('Single Run');
        expect(FormatSearchScopeAccessLabel('All')).toBe('All Active Scopes');
        expect(FormatSearchScopeAccessLabel('Assigned')).toBe('Assigned Scopes Only');
        expect(FormatSearchScopeAccessLabel(null)).toBe('None');
    });

    it('truncates long descriptions cleanly on word boundaries', () => {
        expect(BuildSkillSnippet('  Short   summary  ', 50)).toBe('Short summary');
        expect(BuildSkillSnippet('', 50)).toBe('');
        const longText = 'Triages incoming executive email messages, drafts concise replies, and archives newsletters automatically when requested.';
        const snippet = BuildSkillSnippet(longText, 60);
        expect(snippet.length).toBeLessThanOrEqual(60);
        expect(snippet.endsWith('…')).toBe(true);
    });

    it('computes instruction char, word, line, and token metrics', () => {
        expect(ComputeInstructionMetrics('')).toEqual({ CharCount: 0, WordCount: 0, LineCount: 0, ApproxTokens: 0 });
        const metrics = ComputeInstructionMetrics('Line one here\nLine two here');
        expect(metrics.WordCount).toBe(6);
        expect(metrics.LineCount).toBe(2);
        expect(metrics.CharCount).toBe(27);
        expect(metrics.ApproxTokens).toBeGreaterThan(0);
    });

    it('formats singular and plural counts cleanly', () => {
        expect(FormatCountLabel(0, 'action')).toBe('0 actions');
        expect(FormatCountLabel(1, 'action')).toBe('1 action');
        expect(FormatCountLabel(4, 'agent')).toBe('4 agents');
    });

    it('resolves linked actions case-insensitively by UUID and sorts alphabetically', () => {
        const actions = ResolveSkillLinkedActions(
            'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA',
            [
                { ID: 'l1', SkillID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', ActionID: 'a2', Action: 'Fallback Z' },
                { ID: 'l2', SkillID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', ActionID: 'a1', Action: 'Fallback A' },
                { ID: 'l3', SkillID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', ActionID: 'a1', Action: 'Other' },
            ],
            [
                { ID: 'A1', Name: 'Archive Message', Description: 'Archives message', Status: 'Active', IconClass: 'fa-solid fa-box-archive', Category: 'Mail' },
                { ID: 'A2', Name: 'Send Reply', Description: 'Sends reply', Status: 'Active', IconClass: null, Category: 'Mail' },
            ],
        );
        expect(actions.map((a) => a.Name)).toEqual(['Archive Message', 'Send Reply']);
        expect(actions[0].IconClass).toBe('fa-solid fa-box-archive');
        expect(actions[1].IconClass).toBe('fa-solid fa-bolt');
    });

    it('resolves bound agents and sub-agents by UUID', () => {
        const agents = ResolveSkillBoundAgents(
            'SKILL-1',
            [{ ID: 'as1', SkillID: 'skill-1', AgentID: 'ag1', Agent: 'Sage' }],
            [{
                ID: 'AG1',
                Name: 'Sage',
                Description: 'Core assistant',
                Status: 'Active',
                AcceptsSkills: 'All',
                SkillActivationMode: 'Auto',
                IconClass: 'fa-solid fa-sparkles',
                LogoURL: null,
                Category: 'Core',
            }],
        );
        expect(agents).toHaveLength(1);
        expect(agents[0].AcceptsSkills).toBe('All');
        expect(agents[0].SkillActivationMode).toBe('Auto');

        const subAgents = ResolveSkillSubAgents(
            'SKILL-1',
            [{ ID: 'sa1', SkillID: 'skill-1', SubAgentID: 'ag2', SubAgent: 'Researcher' }],
            [{
                ID: 'AG2',
                Name: 'Researcher',
                Description: 'Deep search sub-agent',
                Status: 'Active',
                IconClass: null,
                LogoURL: null,
            }],
        );
        expect(subAgents).toHaveLength(1);
        expect(subAgents[0].Name).toBe('Researcher');
    });

    it('builds structured hovercard summary fields with wide description snippet', () => {
        const fields = BuildSkillPreviewSummaryFields({
            ID: 'sk-1',
            Name: 'Inbox Management',
            Description: 'Organizes messages, applies triage rules, and drafts responses.',
            Status: 'Active',
            Category: 'Productivity',
            ActivationMode: 'Auto',
            ActivationScope: 'Run',
            SearchScopeAccess: 'None',
            IconClass: 'fa-solid fa-inbox',
            IsCanonical: true,
            LinkedActionCount: 3,
            BoundAgentCount: 2,
            SubAgentCount: 1,
        });

        expect(fields.find((f) => f.FieldName === 'ActivationMode')?.Value).toBe('Auto (Agent + User)');
        expect(fields.find((f) => f.FieldName === 'LinkedActions')?.Value).toBe('3 actions');
        expect(fields.find((f) => f.FieldName === 'BoundAgents')?.Value).toBe('2 agents');
        expect(fields.find((f) => f.FieldName === 'SubAgents')?.Value).toBe('1 sub-agent');
        const desc = fields.find((f) => f.FieldName === 'Description');
        expect(desc?.IsWide).toBe(true);
        expect(desc?.Value).toContain('Organizes messages');
    });
});
