/**
 * The permissions panels read "no rows" as an access level (private to the owner), so a failed
 * read must not come back as an empty list. These tests pin that both services
 * reject on a failed read, and that the ancestor summary reports `unknown` instead of "no limits".
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import { AgentPermissionsService } from './agent-permissions.service';
import { SkillPermissionsService } from './skill-permissions.service';

type RunViewFn = (params: RunViewParams) => Promise<RunViewResult>;

function stubRunView(impl: RunViewFn): void {
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: impl } as unknown as RunView);
}

const failed: RunViewResult = { Success: false, ErrorMessage: 'database offline', Results: [] } as unknown as RunViewResult;
const ok = (Results: object[]): RunViewResult => ({ Success: true, Results } as unknown as RunViewResult);

/** Failing permission reads; users succeed empty. */
const failPermissions: RunViewFn = async (p) => (p.EntityName === 'MJ: Users' ? ok([]) : failed);

function withProvider<T extends { Provider: IMetadataProvider | null }>(svc: T): T {
    svc.Provider = { Roles: [] } as unknown as IMetadataProvider;
    return svc;
}

afterEach(() => vi.restoreAllMocks());

describe('permission services fail loudly', () => {
    it('AgentPermissionsService.LoadAll rejects when the permission rows cannot be read', async () => {
        stubRunView(failPermissions);
        await expect(withProvider(new AgentPermissionsService()).LoadAll('agent-1')).rejects.toThrow('database offline');
    });

    it('SkillPermissionsService.LoadAll rejects when the permission rows cannot be read', async () => {
        stubRunView(failPermissions);
        await expect(withProvider(new SkillPermissionsService()).LoadAll('skill-1')).rejects.toThrow('database offline');
    });
});

describe('AgentPermissionsService.LoadAncestorRunGate', () => {
    const derived = { ID: 'leaf', Name: 'Pepper', BaseAgentID: 'root', BaseAgentIDPath: 'root/leaf' };

    it('reports unknown, not "no limits", when the ancestors cannot be read', async () => {
        stubRunView(async () => failed);
        expect(await withProvider(new AgentPermissionsService()).LoadAncestorRunGate(derived)).toEqual({ Kind: 'unknown' });
    });

    const rootAncestor = [{ ID: 'root', Name: 'Chief of Staff', BaseAgentID: null }];
    const withAncestorRows = (rows: object[]): RunViewFn => async (p) =>
        p.EntityName === 'MJ: AI Agents' ? ok(rootAncestor) : ok(rows);

    it.each([
        ['no rows', []],
        ['only a role grant', [{ AgentID: 'root', Type: 'Role', CanRun: true, CanEdit: false, CanDelete: false }]],
        ['a view-only Everyone grant', [{ AgentID: 'root', Type: 'Everyone', CanRun: false, CanEdit: false, CanDelete: false }]],
    ])('names a root ancestor with %s', async (_label, rows) => {
        stubRunView(withAncestorRows(rows));
        const gate = await withProvider(new AgentPermissionsService()).LoadAncestorRunGate(derived);
        expect(gate).toEqual({ Kind: 'restricted', AncestorNames: ['Chief of Staff'] });
    });

    it('reports no limit when an Everyone grant lets every signed-in user run the ancestor', async () => {
        stubRunView(withAncestorRows([{ AgentID: 'root', Type: 'Everyone', CanRun: true, CanEdit: false, CanDelete: false }]));
        const gate = await withProvider(new AgentPermissionsService()).LoadAncestorRunGate(derived);
        expect(gate).toEqual({ Kind: 'none' });
    });

    it('skips the lookup for a root agent', async () => {
        const runView = vi.fn<RunViewFn>();
        stubRunView(runView);
        const gate = await withProvider(new AgentPermissionsService()).LoadAncestorRunGate({ ID: 'root', Name: 'Root', BaseAgentID: null });
        expect(gate).toEqual({ Kind: 'none' });
        expect(runView).not.toHaveBeenCalled();
    });
});
