import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunActionParams } from '@memberjunction/actions-base';
import { ProjectHubEngine } from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import {
  GetProjectContentsAction,
  LinkRecordToProjectAction,
  ListProjectsAction,
  UpdateProjectInstructionsAction,
} from '../custom/projects/project-actions';

describe('Core Project Actions — policy scoping and validation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function makeParams(pairs: Array<{ Name: string; Value: unknown }>): RunActionParams {
    return {
      Action: { ID: 'act-1', Name: 'Test' } as RunActionParams['Action'],
      ContextUser: { ID: 'USER-1', Name: 'Amith', Email: 'amith@example.com', UserRoles: [] } as RunActionParams['ContextUser'],
      Params: pairs.map((p) => ({ Name: p.Name, Type: 'Input', Value: p.Value })),
      Filters: [],
    };
  }

  it('GetProjectContentsAction denies access with PROJECT_SCOPE_DENIED when project is excluded by AIAgentUserPolicy', async () => {
    vi.spyOn(AgentUserPolicyEngine.Instance, 'GetActiveExecutingAgentID').mockReturnValue('AGENT-COS');
    vi.spyOn(AgentUserPolicyEngine.Instance, 'GetActivePolicyCeilingAgentIDs').mockReturnValue([]);
    vi.spyOn(ProjectHubEngine.Instance, 'ResolveEffectiveAgentProjectScope').mockResolvedValue({
      Mode: 'Exclude',
      ProjectIDs: ['PROJ-SECRET'],
    });

    const action = new GetProjectContentsAction();
    const res = await action.Run(makeParams([{ Name: 'ProjectID', Value: 'proj-secret' }]));
    expect(res.Success).toBe(false);
    expect(res.ResultCode).toBe('PROJECT_SCOPE_DENIED');
  });

  it('LinkRecordToProjectAction denies linking into a project outside Include scope', async () => {
    vi.spyOn(AgentUserPolicyEngine.Instance, 'GetActiveExecutingAgentID').mockReturnValue('AGENT-SAGE');
    vi.spyOn(AgentUserPolicyEngine.Instance, 'GetActivePolicyCeilingAgentIDs').mockReturnValue([]);
    vi.spyOn(ProjectHubEngine.Instance, 'ResolveEffectiveAgentProjectScope').mockResolvedValue({
      Mode: 'Include',
      ProjectIDs: ['PROJ-ALLOWED'],
    });

    const action = new LinkRecordToProjectAction();
    const res = await action.Run(
      makeParams([
        { Name: 'ProjectID', Value: 'PROJ-OTHER' },
        { Name: 'EntityName', Value: 'MJ: Inbox Threads' },
        { Name: 'RecordID', Value: 'THREAD-9' },
      ]),
    );
    expect(res.Success).toBe(false);
    expect(res.ResultCode).toBe('PROJECT_SCOPE_DENIED');
  });

  it('ListProjectsAction forwards active agent IDs to ProjectHubEngine.LoadAccessibleProjects', async () => {
    vi.spyOn(AgentUserPolicyEngine.Instance, 'GetActiveExecutingAgentID').mockReturnValue('AGENT-COS');
    vi.spyOn(AgentUserPolicyEngine.Instance, 'GetActivePolicyCeilingAgentIDs').mockReturnValue([]);
    const loadSpy = vi.spyOn(ProjectHubEngine.Instance, 'LoadAccessibleProjects').mockResolvedValue([]);

    const action = new ListProjectsAction();
    const res = await action.Run(makeParams([{ Name: 'Query', Value: 'Board' }]));

    expect(res.Success).toBe(true);
    expect(loadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ AgentIDs: ['AGENT-COS'], Query: 'Board' }),
      expect.anything(),
      undefined,
    );
  });

  it('UpdateProjectInstructionsAction enforces missing ProjectID validation', async () => {
    const action = new UpdateProjectInstructionsAction();
    const res = await action.Run(makeParams([{ Name: 'Instructions', Value: 'Keep concise' }]));
    expect(res.Success).toBe(false);
    expect(res.ResultCode).toBe('MISSING_PARAMETER');
  });
});
