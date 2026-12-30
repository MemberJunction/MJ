import { beforeEach, expect, it, vi } from 'vitest';
import { RunView } from '@memberjunction/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { CreateServerActionExecutionPolicy } from '../services/ActionExecutionPolicy.js';

const { direct, reader, agent } = vi.hoisted(() => ({
    direct: vi.fn(), reader: { ID: 'system' }, agent: vi.fn(),
}));
vi.mock('@memberjunction/actions-base', () => ({ CheckActionRunAuthorization: direct }));
vi.mock('@memberjunction/sqlserver-dataprovider', async (importOriginal) => ({
    ...await importOriginal<typeof import('@memberjunction/sqlserver-dataprovider')>(),
    UserCache: { Instance: { GetSystemUser: () => reader } },
}));
vi.mock('@memberjunction/ai-agents', () => ({ GetActiveExecutingAgentID: agent }));
vi.mock('@memberjunction/ai-engine-base', () => ({ AIAgentPermissionHelper: { HasPermission: async () => true } }));

const policy = CreateServerActionExecutionPolicy();
const Provider = {} as IMetadataProvider;
const User = { ID: 'caller' } as UserInfo;
const ActionID = 'abcdef00-0000-4000-8000-000000000001';
const request = { ActionID, Principal: { User, Provider } };

beforeEach(() => {
    agent.mockReset().mockReturnValue(undefined);
    direct.mockReset().mockResolvedValue({ ActionID, Reason: 'denied' });
});

it('checks direct grant when no agent context is supplied', async () => {
    expect(await policy.Check(request)).not.toBeNull();
    expect(direct).toHaveBeenCalledWith([ActionID], User, Provider, reader);
});

it('requires a live executing agent matching the binding', async () => {
    agent.mockReturnValue(undefined);
    expect(await policy.Check({ ...request, AgentID: 'abcdef00-0000-4000-8000-000000000002' })).not.toBeNull();
    agent.mockReturnValue('abcdef00-0000-4000-8000-000000000099');
    expect(await policy.Check({ ...request, AgentID: 'abcdef00-0000-4000-8000-000000000002' })).not.toBeNull();
});

const AgentID = 'abcdef00-0000-4000-8000-000000000003';
const SkillID = 'abcdef00-0000-4000-8000-000000000005';
function rows<T>(...Results: T[]) {
    return { Success: true, Results, RowCount: Results.length, TotalRowCount: Results.length, ExecutionTime: 0, ErrorMessage: '' };
}

it.each(['direct', 'step', 'skill', 'revoked', 'inactive', 'absent'])('checks %s bindings', async mode => {
    agent.mockReturnValue(AgentID);
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce(rows(
        { ID: AgentID, Status: mode === 'inactive' ? 'Disabled' : 'Active' }
    )).mockResolvedValue(rows({ ID: SkillID }));
    vi.spyOn(RunView.prototype, 'RunViews').mockResolvedValue([
        mode === 'direct' ? rows({ AgentID, Status: 'Active' }) : mode === 'revoked' ? rows({ AgentID, Status: 'Revoked' }) : rows(),
        mode === 'step' ? rows({ AgentID }) : rows(),
        rows({ AgentID, SkillID, Status: 'Active' }),
        mode === 'skill' ? rows({ SkillID }) : rows(),
    ]);
    const decision = await policy.Check({ ...request, AgentID });
    expect(decision === null).toBe(['direct', 'step', 'skill'].includes(mode));
    vi.restoreAllMocks();
});
