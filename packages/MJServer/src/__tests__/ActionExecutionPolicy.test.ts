import { beforeEach, expect, it, vi } from 'vitest';
import { RunView } from '@memberjunction/core';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { WithExecutingAgent } from '@memberjunction/actions';
import { CreateServerActionExecutionPolicy, WithTaskActionDispatch } from '../services/ActionExecutionPolicy.js';

const { direct, reader, hasRunPermission } = vi.hoisted(() => ({
    direct: vi.fn(), reader: { ID: 'system' }, hasRunPermission: vi.fn(),
}));
vi.mock('@memberjunction/actions-base', () => ({ CheckActionRunAuthorization: direct }));
vi.mock('@memberjunction/generic-database-provider', () => ({ UserCache: { Instance: { GetSystemUser: () => reader } } }));
vi.mock('@memberjunction/ai-engine-base', () => ({ AIAgentPermissionHelper: { HasPermission: hasRunPermission } }));
const policy = CreateServerActionExecutionPolicy();
const Provider = {} as IMetadataProvider;
const User = { ID: 'caller' } as UserInfo;
const ActionID = 'abcdef00-0000-4000-8000-000000000001';
const request = { ActionID, Principal: { User, Provider } };
const task = { ActionID, UserID: User.ID, Provider, TaskID: 'task' };
beforeEach(() => {
    direct.mockReset().mockResolvedValue({ ActionID, Reason: 'denied' });
    hasRunPermission.mockReset().mockResolvedValue(true);
});
it('consumes exact task delegation once and rechecks nested calls', async () => {
    await WithTaskActionDispatch(task, async () => {
        expect(await policy.Check(request)).toBeNull();
        expect(await policy.Check(request)).not.toBeNull();
    });
    expect(direct).toHaveBeenCalledTimes(1);
    expect(direct).toHaveBeenCalledWith([ActionID], User, Provider, reader);
});
it.each([{ UserID: 'other' }, { ActionID: 'other' }, { Provider: {} as IMetadataProvider }])(
    'requires a direct grant on mismatch %j', async change => {
        expect(await WithTaskActionDispatch({ ...task, ...change }, () => policy.Check(request))).not.toBeNull();
        expect(direct).toHaveBeenCalledWith([ActionID], User, Provider, reader);
    });
it('requires a live executing agent matching the binding', async () => {
    expect(await policy.Check({ ...request, AgentID: 'abcdef00-0000-4000-8000-000000000002' })).not.toBeNull();
    expect(await WithExecutingAgent('abcdef00-0000-4000-8000-000000000099', () => policy.Check({ ...request, AgentID: 'abcdef00-0000-4000-8000-000000000002' }))).not.toBeNull();
});

const AgentID = 'abcdef00-0000-4000-8000-000000000003';
const base = 'abcdef00-0000-4000-8000-000000000004';
const SkillID = 'abcdef00-0000-4000-8000-000000000005';
function rows<T>(...Results: T[]) {
    return { Success: true, Results, RowCount: Results.length, TotalRowCount: Results.length, ExecutionTime: 0, ErrorMessage: '' };
}

it('refuses agent actions when caller lacks agent run permission', async () => {
    hasRunPermission.mockResolvedValueOnce(false);
    const rvSpy = vi.spyOn(RunView.prototype, 'RunView');
    expect(await WithExecutingAgent(AgentID, () => policy.Check({ ...request, AgentID }))).not.toBeNull();
    expect(rvSpy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
});

it('authorizes runtime-added actions for an active agent when not explicitly revoked', async () => {
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce(rows(
        { ID: AgentID, BaseAgentID: null, Status: 'Active' }
    ));
    const viewsSpy = vi.spyOn(RunView.prototype, 'RunViews').mockResolvedValueOnce([rows(), rows()]);
    expect(await WithExecutingAgent(AgentID, () => policy.Check({ ...request, AgentID, RuntimeAdded: true }))).toBeNull();
    expect(viewsSpy).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
});

it('refuses a runtime-added or skill-activated action when explicitly revoked on the agent', async () => {
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValueOnce(rows(
        { ID: AgentID, BaseAgentID: null, Status: 'Active' }
    ));
    vi.spyOn(RunView.prototype, 'RunViews').mockResolvedValueOnce([
        rows({ AgentID, Status: 'Revoked' }),
        rows(),
    ]);
    expect(await WithExecutingAgent(AgentID, () => policy.Check({ ...request, AgentID, RuntimeAdded: true }))).not.toBeNull();
    vi.restoreAllMocks();
});

it.each(['inherited', 'skill', 'revoked', 'inactive', 'cycle', 'absent'])('checks %s bindings', async mode => {
    const agentsByID = new Map([
        [AgentID, { ID: AgentID, BaseAgentID: base, Status: mode === 'inactive' ? 'Disabled' : 'Active' }],
        [base, { ID: base, BaseAgentID: mode === 'cycle' ? AgentID : null, Status: 'Active' }],
    ]);
    vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
        if (params.EntityName === 'MJ: AI Agents') {
            const match = /ID='([^']+)'/.exec(params.ExtraFilter ?? '');
            const found = match ? agentsByID.get(match[1]) : undefined;
            return found ? rows(found) : rows();
        }
        return rows({ ID: SkillID });
    });
    const grants = [{ AgentID: base, Status: 'Active' }];
    if (mode === 'revoked') grants.push({ AgentID, Status: 'Revoked' });
    vi.spyOn(RunView.prototype, 'RunViews')
        .mockResolvedValueOnce([
            mode === 'skill' || mode === 'absent' ? rows() : rows(...grants),
            rows(),
        ])
        .mockResolvedValueOnce([
            rows({ AgentID: base, SkillID, Status: 'Active' }),
            mode === 'skill' ? rows({ SkillID }) : rows(),
        ]);
    const decision = await WithExecutingAgent(AgentID, () => policy.Check({ ...request, AgentID }));
    expect(decision === null).toBe(['skill', 'inherited'].includes(mode));
    vi.restoreAllMocks();
});
