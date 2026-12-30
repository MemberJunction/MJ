import { beforeEach, expect, it, vi } from 'vitest';
import { RunView } from '@memberjunction/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { CreateServerActionExecutionPolicy, WithTaskActionDispatch } from '../services/ActionExecutionPolicy.js';

const { current, direct, reader, agent } = vi.hoisted(() => ({
    current: vi.fn(), direct: vi.fn(), reader: { ID: 'system' }, agent: vi.fn(),
}));
vi.mock('@memberjunction/task-graph', () => ({ GetCurrentTaskGraphActionContext: current }));
vi.mock('@memberjunction/actions-base', () => ({ CheckActionRunAuthorization: direct }));
vi.mock('@memberjunction/generic-database-provider', () => ({ UserCache: { Instance: { GetSystemUser: () => reader } } }));
vi.mock('@memberjunction/ai-core-plus', () => ({ AgentUserPolicyEngine: { Instance: { GetActiveExecutingAgentID: agent } } }));
vi.mock('@memberjunction/ai-engine-base', () => ({ AIAgentPermissionHelper: { HasPermission: async () => true } }));
const policy = CreateServerActionExecutionPolicy();
const Provider = {} as IMetadataProvider;
const User = { ID: 'caller' } as UserInfo;
const ActionID = 'abcdef00-0000-4000-8000-000000000001';
const request = { ActionID, Principal: { User, Provider } };
const task = { ActionID, UserID: User.ID, Provider, TaskID: 'task' };
beforeEach(() => {
    current.mockReturnValue(task);
    direct.mockReset().mockResolvedValue({ ActionID, Reason: 'denied' });
});
it('consumes exact task delegation once and rechecks nested calls', async () => {
    await WithTaskActionDispatch(task.TaskID, async () => {
        expect(await policy.Check(request)).toBeNull();
        expect(await policy.Check(request)).not.toBeNull();
    });
    expect(direct).toHaveBeenCalledTimes(1);
    expect(direct).toHaveBeenCalledWith([ActionID], User, Provider, reader);
});
it.each([{ TaskID: 'other' }, { UserID: 'other' }, { ActionID: 'other' }, { Provider: {} }])(
    'requires a direct grant on mismatch %j', async change => {
        current.mockReturnValue({ ...task, ...change });
        expect(await WithTaskActionDispatch(task.TaskID, () => policy.Check(request))).not.toBeNull();
        expect(direct).toHaveBeenCalledWith([ActionID], User, Provider, reader);
    });
it('requires a live executing agent matching the binding', async () => {
    agent.mockReturnValue(null);
    expect(await policy.Check({ ...request, AgentID: 'abcdef00-0000-4000-8000-000000000002' })).not.toBeNull();
});

const AgentID = 'abcdef00-0000-4000-8000-000000000003';
const base = 'abcdef00-0000-4000-8000-000000000004';
const SkillID = 'abcdef00-0000-4000-8000-000000000005';
function rows<T>(...Results: T[]) {
    return { Success: true, Results, RowCount: Results.length, TotalRowCount: Results.length, ExecutionTime: 0, ErrorMessage: '' };
}

it.each(['inherited', 'skill', 'revoked', 'inactive', 'cycle', 'absent'])('checks %s bindings', async mode => {
    agent.mockReturnValue(AgentID);
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce(rows(
        { ID: AgentID, BaseAgentID: base, Status: mode === 'inactive' ? 'Disabled' : 'Active' },
        { ID: base, BaseAgentID: mode === 'cycle' ? AgentID : null, Status: 'Active' }
    )).mockResolvedValue(rows({ ID: SkillID }));
    const grants = [{ AgentID: base, Status: 'Active' }];
    if (mode === 'revoked') grants.push({ AgentID, Status: 'Revoked' });
    vi.spyOn(RunView.prototype, 'RunViews').mockResolvedValue([
        mode === 'skill' || mode === 'absent' ? rows() : rows(...grants), rows(),
        rows({ AgentID: base, SkillID, Status: 'Active' }), mode === 'skill' ? rows({ SkillID }) : rows(),
    ]);
    const decision = await policy.Check({ ...request, AgentID });
    expect(decision === null).toBe(['skill', 'inherited'].includes(mode));
    vi.restoreAllMocks();
});
