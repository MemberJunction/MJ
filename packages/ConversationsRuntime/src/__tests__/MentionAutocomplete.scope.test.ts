/**
 * @fileoverview The per-composer scope on MentionAutocomplete's '@' list.
 *
 * MentionAutocomplete is one process-wide instance serving every composer on the page, so a host
 * that runs two chats side by side (a team chat and a direct chat, say) must be able to give each
 * its own '@' list without either leaking into the other. The scope therefore travels with each
 * call rather than living on the engine. Pinned here:
 *   - no scope keeps today's list: every runnable agent, and the current user;
 *   - AllowedAgentIDs narrows the agents (case-insensitive IDs), and [] offers none;
 *   - People replaces the engine's user list;
 *   - two scopes used alternately never see each other's agents or people.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockGetSkillsForAgent = vi.fn().mockReturnValue([]);

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: {
        Instance: {
            GetAgentConfigurationPresets: vi.fn().mockReturnValue([]),
            GetSkillsForAgent: (...args: unknown[]) => mockGetSkillsForAgent(...args),
        },
    },
    AIAgentPermissionHelper: { HasPermission: vi.fn().mockResolvedValue(true) },
    AISkillPermissionHelper: { HasPermission: vi.fn().mockResolvedValue(true) },
}));

vi.mock('@memberjunction/core', () => ({
    Metadata: class {
        public static Provider = {};
    },
}));
vi.mock('@memberjunction/core-entities', () => ({
    QueryEngine: { Instance: { Config: vi.fn().mockResolvedValue(undefined), Queries: [] } },
}));

import { MentionAutocomplete } from '../mentions/MentionAutocomplete';
import type { MentionSuggestion, MentionSuggestionScope } from '../mentions/MentionSuggestion';

const RESEARCH = { ID: 'AAAAAAAA-0000-0000-0000-000000000001', Name: 'Research', Description: 'finds things', IconClass: null, LogoURL: null };
const WRITER = { ID: 'AAAAAAAA-0000-0000-0000-000000000002', Name: 'Writer', Description: null, IconClass: null, LogoURL: null };
const CODER = { ID: 'AAAAAAAA-0000-0000-0000-000000000003', Name: 'Code Helper', Description: null, IconClass: null, LogoURL: null };
const CURRENT_USER = { ID: 'user-me', Name: 'Me Myself', Email: 'me@example.com' };

interface EngineCaches {
    agentsCache: unknown[];
    restrictedAgentsCache: unknown[];
    usersCache: unknown[];
    entitiesCache: unknown[];
    skillsCache: unknown[];
    currentUser: unknown;
}

function names(list: MentionSuggestion[], type: 'agent' | 'user'): string[] {
    return list.filter((s) => s.type === type).map((s) => s.name);
}

describe('MentionAutocomplete — per-composer scope on the @ list', () => {
    let engine: MentionAutocomplete;

    beforeEach(() => {
        mockGetSkillsForAgent.mockReset();
        mockGetSkillsForAgent.mockReturnValue([]);
        engine = MentionAutocomplete.Instance;
        const caches = engine as unknown as EngineCaches;
        caches.agentsCache = [RESEARCH, WRITER, CODER];
        caches.restrictedAgentsCache = [];
        caches.usersCache = [CURRENT_USER];
        caches.entitiesCache = [];
        caches.skillsCache = [];
        caches.currentUser = CURRENT_USER;
    });

    it('with no scope, offers every runnable agent and the current user (unchanged)', () => {
        const list = engine.GetSuggestions('', true, '@');
        expect(names(list, 'agent').sort()).toEqual(['Code Helper', 'Research', 'Writer']);
        expect(names(list, 'user')).toEqual(['Me Myself']);
    });

    it('narrows the agents to the allowed list, comparing IDs case-insensitively', () => {
        const scope: MentionSuggestionScope = { AllowedAgentIDs: [RESEARCH.ID.toLowerCase()] };
        expect(names(engine.GetSuggestions('', true, '@', null, scope), 'agent')).toEqual(['Research']);
    });

    it('an empty allowed list offers no agent', () => {
        expect(names(engine.GetSuggestions('', true, '@', null, { AllowedAgentIDs: [] }), 'agent')).toEqual([]);
    });

    it('offers the host\'s people in place of the engine\'s user list, and still filters by the query', () => {
        const scope: MentionSuggestionScope = {
            People: [
                { ID: 'p-1', Name: 'Ada Lovelace', Email: 'ada@example.com' },
                { ID: 'p-2', Name: 'Grace Hopper' },
            ],
        };
        const all = engine.GetSuggestions('', true, '@', null, scope);
        expect(names(all, 'user')).toEqual(['Ada Lovelace', 'Grace Hopper']);
        expect(all.find((s) => s.id === 'p-1')?.description).toBe('ada@example.com');

        expect(names(engine.GetSuggestions('grace', true, '@', null, scope), 'user')).toEqual(['Grace Hopper']);
    });

    it('offers no people when the composer excludes users, whatever the scope', () => {
        const list = engine.GetSuggestions('', false, '@', null, { People: [{ ID: 'p-1', Name: 'Ada Lovelace' }] });
        expect(names(list, 'user')).toEqual([]);
    });

    it('keeps two composers\' lists apart when their calls interleave', () => {
        const teamChat: MentionSuggestionScope = {
            AllowedAgentIDs: [RESEARCH.ID, WRITER.ID],
            People: [{ ID: 'p-1', Name: 'Ada Lovelace' }, { ID: 'p-2', Name: 'Grace Hopper' }],
        };
        const directChat: MentionSuggestionScope = {
            AllowedAgentIDs: [CODER.ID],
            People: [{ ID: 'p-3', Name: 'Alan Turing' }],
        };

        const teamFirst = engine.GetSuggestions('', true, '@', null, teamChat);
        const direct = engine.GetSuggestions('', true, '@', null, directChat);
        const teamAgain = engine.GetSuggestions('', true, '@', null, teamChat);
        const unscoped = engine.GetSuggestions('', true, '@');

        expect(names(teamFirst, 'agent').sort()).toEqual(['Research', 'Writer']);
        expect(names(teamFirst, 'user')).toEqual(['Ada Lovelace', 'Grace Hopper']);
        expect(names(direct, 'agent')).toEqual(['Code Helper']);
        expect(names(direct, 'user')).toEqual(['Alan Turing']);
        expect(teamAgain).toEqual(teamFirst);
        expect(names(unscoped, 'user')).toEqual(['Me Myself']);
        expect(names(unscoped, 'agent')).toHaveLength(3);
    });

    it('leaves the # list alone — the scope narrows only agents and people', () => {
        (engine as unknown as { entitiesCache: unknown[] }).entitiesCache = [
            { ID: 'e-1', Name: 'Accounts', DisplayName: null, DisplayNameOrName: 'Accounts', Description: null, Icon: null },
        ];
        const hash = engine.GetSuggestions('', true, '#', null, { AllowedAgentIDs: [], People: [] });
        expect(hash.map((s) => s.name)).toEqual(['Accounts']);
    });

    it('surfaces restricted agents ONLY when scope.AllowedAgentIDs explicitly grants them', () => {
        const SPACE_AGENT = {
            ID: '9E6D761A-197A-40AF-995B-3D3DD9BD7B9E',
            Name: 'Collaboration Space Agent',
            Description: 'Space assistant',
            IconClass: 'fa-solid fa-users-viewfinder',
            LogoURL: null,
            IsRestricted: true,
        };
        (engine as unknown as EngineCaches).restrictedAgentsCache = [SPACE_AGENT];

        // Unscoped global chat MUST NOT see restricted agents
        expect(names(engine.GetSuggestions('', true, '@'), 'agent')).not.toContain('Collaboration Space Agent');
        expect(engine.GetAvailableAgents().map((a) => a.Name)).not.toContain('Collaboration Space Agent');

        // Scoped host explicitly granting the restricted agent DOES see it (with Chat Default boost)
        const scoped = engine.GetSuggestions('', true, '@', null, {
            AllowedAgentIDs: [SPACE_AGENT.ID.toLowerCase()],
            DefaultChatAgentID: SPACE_AGENT.ID,
        });
        expect(names(scoped, 'agent')).toEqual(['Collaboration Space Agent']);
        expect(scoped[0].isDefaultChatAgent).toBe(true);
        expect(scoped[0].group).toBe('frequent');

        // Shared filter also surfaces it
        const sharedOnly = engine.GetSuggestions('', true, '@', null, {
            AllowedAgentIDs: [SPACE_AGENT.ID],
            PopulationFilter: 'shared',
        });
        expect(names(sharedOnly, 'agent')).toEqual(['Collaboration Space Agent']);
    });

    it('intersects /skill suggestions for an explicitly permitted restricted target agent (MJ-P1-4)', () => {
        const SPACE_AGENT = {
            ID: '9E6D761A-197A-40AF-995B-3D3DD9BD7B9E',
            Name: 'Collaboration Space Agent',
            IsRestricted: true,
        };
        const SKILL_A = { ID: '11111111-0000-0000-0000-000000000001', Name: 'Summarize', Description: 'Summary skill', IconClass: null, Color: null };
        const SKILL_B = { ID: '22222222-0000-0000-0000-000000000002', Name: 'SQL Query', Description: 'SQL skill', IconClass: null, Color: null };
        const SKILL_C = { ID: '33333333-0000-0000-0000-000000000003', Name: 'Hidden Skill', Description: 'Not user runnable', IconClass: null, Color: null };

        const caches = engine as unknown as EngineCaches;
        caches.restrictedAgentsCache = [SPACE_AGENT];
        caches.skillsCache = [SKILL_A, SKILL_B];

        // Restricted agent only accepts SKILL_B and SKILL_C (user can only run SKILL_A & SKILL_B)
        mockGetSkillsForAgent.mockImplementation((agent: { ID: string }) =>
            agent.ID === SPACE_AGENT.ID ? [SKILL_B, SKILL_C] : [SKILL_A]
        );

        const narrowed = engine.GetSuggestions('', true, '/', SPACE_AGENT.ID.toLowerCase());
        expect(mockGetSkillsForAgent).toHaveBeenCalledWith(SPACE_AGENT);
        expect(narrowed.map((s) => s.name)).toEqual(['SQL Query']);

        // Unknown target agent falls back to the user's full runnable skill catalog
        const unknownTarget = engine.GetSuggestions('', true, '/', '00000000-0000-0000-0000-000000000000');
        expect(unknownTarget.map((s) => s.name)).toEqual(['SQL Query', 'Summarize']);
    });

    it('HasMyAgentsInScope checks the un-truncated scoped set across agentsCache and restrictedAgentsCache (MJ-P1-3)', () => {
        const MY_PUBLIC_AGENT = {
            ID: 'BBBBBBBB-0000-0000-0000-000000000001',
            Name: 'My Public Helper',
            BaseAgentID: RESEARCH.ID,
            OwnerUserID: CURRENT_USER.ID.toUpperCase(),
        };
        const MY_RESTRICTED_AGENT = {
            ID: 'BBBBBBBB-0000-0000-0000-000000000002',
            Name: 'My Restricted Space Helper',
            BaseAgentID: RESEARCH.ID,
            OwnerUserID: CURRENT_USER.ID,
            IsRestricted: true,
        };
        const OTHER_USERS_DERIVED = {
            ID: 'BBBBBBBB-0000-0000-0000-000000000003',
            Name: 'Teammate Agent',
            BaseAgentID: RESEARCH.ID,
            OwnerUserID: 'other-user',
        };

        const caches = engine as unknown as EngineCaches;
        caches.agentsCache = [RESEARCH, WRITER, OTHER_USERS_DERIVED];
        caches.restrictedAgentsCache = [MY_RESTRICTED_AGENT];

        // Only restricted personal agent exists — unscoped MUST report false
        expect(engine.HasMyAgentsInScope()).toBe(false);
        expect(engine.HasMyAgentsInScope(null)).toBe(false);
        // Empty allowed list MUST report false
        expect(engine.HasMyAgentsInScope([])).toBe(false);
        // Explicit AllowedAgentIDs granting the restricted personal agent reports true (case-insensitive)
        expect(engine.HasMyAgentsInScope([MY_RESTRICTED_AGENT.ID.toLowerCase()])).toBe(true);

        // Add an unrestricted personal agent beyond many shared agents
        caches.agentsCache = [RESEARCH, WRITER, OTHER_USERS_DERIVED, MY_PUBLIC_AGENT];
        expect(engine.HasMyAgentsInScope()).toBe(true);
        expect(engine.HasMyAgentsInScope([RESEARCH.ID, WRITER.ID])).toBe(false);
        expect(engine.HasMyAgentsInScope([RESEARCH.ID, MY_PUBLIC_AGENT.ID.toLowerCase()])).toBe(true);
        expect(engine.HasMyAgentsInScope([])).toBe(false);
    });
});
