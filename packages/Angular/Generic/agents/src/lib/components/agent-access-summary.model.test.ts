import { describe, it, expect } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { ComputeDirectAIAgentPermissions, type AIAgentPermissionAccessRow } from '@memberjunction/core-entities';
import { UUIDSet } from '@memberjunction/global';
import {
    AgentAccessNode,
    ClassifyAgentDefaultAccess,
    DescribeAncestorRunGate,
    SummarizeAncestorRunGate,
} from './agent-access-summary.model';

/**
 * The agent-level access summary must say what the runtime does. Each case is also checked against
 * `ComputeDirectAIAgentPermissions`, the per-user evaluator the runtime uses, for a signed-in user
 * who is neither owner nor a named grantee.
 */

const OWNER = 'aaaaaaaa-0000-0000-0000-000000000001';
const STRANGER = { ID: 'aaaaaaaa-0000-0000-0000-000000000099', UserRoles: [] } as unknown as UserInfo;

const node = (ID: string, BaseAgentID: string | null, Name: string | null = ID): AgentAccessNode => ({ ID, Name, BaseAgentID });
const permRow = (AgentID: string): AIAgentPermissionAccessRow => ({ AgentID, Type: 'User', UserID: OWNER, RoleID: undefined, CanView: true, CanRun: true, CanEdit: false, CanDelete: false });
const everyoneRow = (AgentID: string): AIAgentPermissionAccessRow => ({ ...permRow(AgentID), Type: 'Everyone', UserID: undefined });

function strangerCanRun(agent: AgentAccessNode, rows: AIAgentPermissionAccessRow[]): boolean {
    return ComputeDirectAIAgentPermissions({ ID: agent.ID, BaseAgentID: agent.BaseAgentID ?? undefined, OwnerUserID: OWNER }, rows, STRANGER, new UUIDSet()).canRun;
}

describe('ClassifyAgentDefaultAccess', () => {
    const cases: Array<[string, AgentAccessNode, number, string, boolean]> = [
        ['root, 0 rows', node('root', null), 0, 'owner-only', false],
        ['root, >=1 rows', node('root', null), 1, 'acl', false],
        ['derived, 0 rows', node('child', 'root'), 0, 'owner-only', false],
        ['derived, >=1 rows', node('child', 'root'), 2, 'acl', false],
    ];

    it.each(cases)('%s', (_label, agent, rowCount, expected, strangerRuns) => {
        expect(ClassifyAgentDefaultAccess(agent, rowCount)).toBe(expected);
        const rows = Array.from({ length: rowCount }, () => permRow(agent.ID));
        expect(strangerCanRun(agent, rows)).toBe(strangerRuns);
    });

    it.each([node('root', null), node('child', 'root')])('classifies an Everyone row as public, which lets a signed-in stranger run %o', (agent) => {
        expect(ClassifyAgentDefaultAccess(agent, 1, true)).toBe('public');
        expect(strangerCanRun(agent, [everyoneRow(agent.ID)])).toBe(true);
    });

    it('treats a blank BaseAgentID with 0 rows as owner-only, and explicit Everyone as public', () => {
        expect(ClassifyAgentDefaultAccess({ BaseAgentID: '   ' }, 0)).toBe('owner-only');
        expect(ClassifyAgentDefaultAccess({ BaseAgentID: '   ' }, 1, true)).toBe('public');
    });
});

describe('SummarizeAncestorRunGate', () => {
    it('reports nothing for a root agent', () => {
        expect(SummarizeAncestorRunGate(node('root', null), [], [])).toEqual({ Kind: 'none' });
    });

    it('reports restricted when a root ancestor has no Everyone grant', () => {
        const gate = SummarizeAncestorRunGate(node('leaf', 'root'), [node('root', null)], []);
        expect(gate).toEqual({ Kind: 'restricted', AncestorNames: ['root'] });
    });

    it('names only the ancestors that do not let every signed-in user run them', () => {
        const ancestors = [node('mid', 'root', 'Sales Chief of Staff'), node('root', null, 'Chief of Staff')];
        const gate = SummarizeAncestorRunGate(node('leaf', 'mid'), ancestors, ['root']);
        expect(gate).toEqual({ Kind: 'restricted', AncestorNames: ['Sales Chief of Staff'] });
    });

    it('reports nothing when an Everyone run grant sits on every ancestor', () => {
        const ancestors = [node('mid', 'root'), node('root', null)];
        expect(SummarizeAncestorRunGate(node('leaf', 'mid'), ancestors, ['MID', 'root'])).toEqual({ Kind: 'none' });
    });

    it('cannot vouch for an ancestor it was not able to read', () => {
        expect(SummarizeAncestorRunGate(node('leaf', 'hidden'), [], [])).toEqual({ Kind: 'unverifiable' });
    });

    it('refuses a chain deeper than five ancestors', () => {
        const ancestors = ['a1', 'a2', 'a3', 'a4', 'a5'].map((id, i, all) => node(id, all[i + 1] ?? 'a6'));
        expect(SummarizeAncestorRunGate(node('leaf', 'a1'), ancestors, [])).toEqual({ Kind: 'too-deep' });
    });

    it('accepts a chain of exactly five ancestors', () => {
        const ancestors = ['a1', 'a2', 'a3', 'a4', 'a5'].map((id, i, all) => node(id, all[i + 1] ?? null));
        const gate = SummarizeAncestorRunGate(node('leaf', 'a1'), ancestors, []);
        expect(gate).toEqual({ Kind: 'restricted', AncestorNames: ['a1', 'a2', 'a3', 'a4', 'a5'] });
    });

    it('refuses a chain that loops', () => {
        const ancestors = [node('a1', 'a2'), node('a2', 'a1')];
        expect(SummarizeAncestorRunGate(node('leaf', 'a1'), ancestors, [])).toEqual({ Kind: 'cycle' });
    });
});

describe('DescribeAncestorRunGate', () => {
    it('has no notice when ancestors impose nothing', () => {
        expect(DescribeAncestorRunGate({ Kind: 'none' })).toBeNull();
    });

    it('names restricting ancestors and says the owner is bound too', () => {
        const text = DescribeAncestorRunGate({ Kind: 'restricted', AncestorNames: ['Chief of Staff'] }) ?? '';
        expect(text).toContain('Chief of Staff');
        expect(text).toContain('including this agent');
    });

    it('agrees in number with how many ancestors restrict running', () => {
        const one = DescribeAncestorRunGate({ Kind: 'restricted', AncestorNames: ['Chief of Staff'] }) ?? '';
        expect(one).toContain('Chief of Staff restricts who can run it');
        expect(one).not.toContain('restrict who can run them');

        const two = DescribeAncestorRunGate({ Kind: 'restricted', AncestorNames: ['Sales Lead', 'Chief of Staff'] }) ?? '';
        expect(two).toContain('Sales Lead, Chief of Staff restrict who can run them');
    });

    it.each(['unverifiable', 'too-deep', 'cycle', 'unknown'] as const)('describes %s', (Kind) => {
        expect(DescribeAncestorRunGate({ Kind })).toMatch(/\S/);
    });
});
