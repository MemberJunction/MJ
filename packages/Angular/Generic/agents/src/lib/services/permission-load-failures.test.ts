/**
 * The permissions panels read "no rows" as an access level (open to everyone, or private to the
 * owner), so a failed read must not come back as an empty list. These tests pin that both services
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

    it('names a root ancestor that has permission rows', async () => {
        stubRunView(async (p) =>
            p.EntityName === 'MJ: AI Agents'
                ? ok([{ ID: 'root', Name: 'Chief of Staff', BaseAgentID: null }])
                : ok([{ AgentID: 'root' }]),
        );
        const gate = await withProvider(new AgentPermissionsService()).LoadAncestorRunGate(derived);
        expect(gate).toEqual({ Kind: 'restricted', AncestorNames: ['Chief of Staff'] });
    });

    it('skips the lookup for a root agent', async () => {
        const runView = vi.fn<RunViewFn>();
        stubRunView(runView);
        const gate = await withProvider(new AgentPermissionsService()).LoadAncestorRunGate({ ID: 'root', Name: 'Root', BaseAgentID: null });
        expect(gate).toEqual({ Kind: 'none' });
        expect(runView).not.toHaveBeenCalled();
    });
});
