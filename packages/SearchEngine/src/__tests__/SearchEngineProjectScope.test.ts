import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { ProjectHubEngine } from '@memberjunction/core-entities';
import { SearchEngine } from '../generic/SearchEngine';
import type { SearchParams, SearchResultItem } from '../generic/search.types';
import type { UserInfo } from '@memberjunction/core';

class TestableSearchEngine extends SearchEngine {
  public async RunFilterByProjectScope(
    results: SearchResultItem[],
    params: SearchParams,
    user: UserInfo,
  ): Promise<SearchResultItem[]> {
    return this.filterByProjectScope(results, params, user);
  }
}

describe('SearchEngine — Cross-App Project Scoping (AIAgentUserPolicy + ProjectScope)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const user = { ID: 'USER-1', Name: 'Amith', Email: 'amith@example.com', UserRoles: [] } as UserInfo;

  function makeHit(entityName: string, recordId: string): SearchResultItem {
    return {
      ID: `${entityName}:${recordId}`,
      EntityName: entityName,
      RecordID: recordId,
      SourceType: 'entity',
      ResultType: 'entity-record',
      Title: recordId,
      Snippet: '',
      Score: 0.9,
      ScoreBreakdown: {},
      Tags: [],
      MatchedAt: new Date(),
    };
  }

  it('passes all results through untouched when policy ProjectScopeMode is All', async () => {
    const engine = new TestableSearchEngine();
    vi.spyOn(ProjectHubEngine.Instance, 'ResolveEffectiveAgentProjectScope').mockResolvedValue({
      Mode: 'All',
      ProjectIDs: [],
    });

    const hits = [makeHit('MJ: Projects', 'P1'), makeHit('MJ: Projects', 'P2')];
    const filtered = await engine.RunFilterByProjectScope(hits, { Query: 'board', AIAgentID: 'AGENT-1' }, user);
    expect(filtered.map((h) => h.RecordID)).toEqual(['P1', 'P2']);
  });

  it('fails closed to empty when Include mode has zero listed projects', async () => {
    const engine = new TestableSearchEngine();
    vi.spyOn(ProjectHubEngine.Instance, 'ResolveEffectiveAgentProjectScope').mockResolvedValue({
      Mode: 'Include',
      ProjectIDs: [],
    });

    const hits = [makeHit('MJ: Projects', 'P1')];
    const filtered = await engine.RunFilterByProjectScope(hits, { Query: 'board', AIAgentID: 'AGENT-1' }, user);
    expect(filtered).toEqual([]);
  });

  it('strictly enforces Include and Exclude modes on MJ: Projects and linked records', async () => {
    const engine = new TestableSearchEngine();
    vi.spyOn(ProjectHubEngine.Instance, 'ResolveEffectiveAgentProjectScope').mockResolvedValue({
      Mode: 'Exclude',
      ProjectIDs: ['P-SECRET'],
    });
    vi.spyOn(
      engine as unknown as { buildProjectMembershipKeySet: () => Promise<{ Keys: Set<string>; Failed: boolean }> },
      'buildProjectMembershipKeySet',
    ).mockResolvedValue({ Keys: new Set<string>(), Failed: false });

    const hits = [makeHit('MJ: Projects', 'P-PUBLIC'), makeHit('MJ: Projects', 'p-secret')];
    const filtered = await engine.RunFilterByProjectScope(hits, { Query: 'board', AIAgentID: 'AGENT-1' }, user);
    expect(filtered.map((h) => h.RecordID)).toEqual(['P-PUBLIC']);
  });

  it('automatically applies active executing agent + ceiling chain even when AIAgentID is omitted', async () => {
    const engine = new TestableSearchEngine();
    vi.spyOn(AgentUserPolicyEngine.Instance, 'GetActiveExecutingAgentID').mockReturnValue('SUB-AGENT');
    vi.spyOn(AgentUserPolicyEngine.Instance, 'GetActivePolicyCeilingAgentIDs').mockReturnValue(['PARENT-AGENT']);
    const scopeSpy = vi
      .spyOn(ProjectHubEngine.Instance, 'ResolveEffectiveAgentProjectScope')
      .mockResolvedValue({ Mode: 'Include', ProjectIDs: ['P-ALLOWED'] });
    vi.spyOn(
      engine as unknown as { buildProjectMembershipKeySet: () => Promise<{ Keys: Set<string>; Failed: boolean }> },
      'buildProjectMembershipKeySet',
    ).mockResolvedValue({ Keys: new Set<string>(), Failed: false });

    const hits = [makeHit('MJ: Projects', 'P-ALLOWED'), makeHit('MJ: Projects', 'P-OTHER')];
    const filtered = await engine.RunFilterByProjectScope(hits, { Query: 'board' }, user);
    expect(scopeSpy).toHaveBeenCalledTimes(1);
    const [calledUserId, calledAgentIds, calledUser] = scopeSpy.mock.calls[0];
    expect(calledUserId).toBe('USER-1');
    expect(calledAgentIds.map((id) => id.toLowerCase())).toEqual(expect.arrayContaining(['sub-agent', 'parent-agent']));
    expect(calledUser).toBe(user);
    expect(filtered.map((h) => h.RecordID)).toEqual(['P-ALLOWED']);
  });

  it('fails closed in Exclude mode when membership lookup fails', async () => {
    const engine = new TestableSearchEngine();
    vi.spyOn(ProjectHubEngine.Instance, 'ResolveEffectiveAgentProjectScope').mockResolvedValue({
      Mode: 'Exclude',
      ProjectIDs: ['P-SECRET'],
    });
    vi.spyOn(
      engine as unknown as { buildProjectMembershipKeySet: () => Promise<{ Keys: Set<string>; Failed: boolean }> },
      'buildProjectMembershipKeySet',
    ).mockResolvedValue({ Keys: new Set<string>(), Failed: true });

    const hits = [makeHit('MJ: Projects', 'P-PUBLIC'), makeHit('MJ: Artifacts', 'ART-1')];
    const filtered = await engine.RunFilterByProjectScope(hits, { Query: 'board', AIAgentID: 'AGENT-1' }, user);
    expect(filtered).toEqual([]);
  });
});
