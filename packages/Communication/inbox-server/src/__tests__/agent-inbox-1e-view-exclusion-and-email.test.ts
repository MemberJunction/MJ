import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { InboxService } from '../engine/inbox-service.js';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const PERSONAL_ACCOUNT_ID = '22222222-2222-4222-8222-222222222201';
const AGENT_ACCOUNT_ID = '22222222-2222-4222-8222-222222222202';
const PEPPER_AGENT_ID = '33333333-3333-4333-8333-333333333301';

const OWNER_USER = {
  ID: OWNER_ID,
  Name: 'Alex Rivera',
  Email: 'alex@example.org',
  UserRoles: [{ Role: 'UI' }],
} as unknown as UserInfo;

function makeProvider(): IMetadataProvider {
  return {
    EntityByName: (name: string) => ({
      Name: name,
      FieldLevelSecurityApplies: false,
      GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
      CheckPermissions: () => true,
      GetDeniedReadFields: () => new Set<string>(),
    }),
    Users: [OWNER_USER],
    Roles: [],
    Entities: [],
  } as unknown as IMetadataProvider;
}

describe('Slice 1E Server: Agent Inbox exclusion from Combined View + Non-enumerating email availability', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.INBOX_HMAC_SECRET = 'test-secret-agent-inbox-1e';
  });

  it('CheckAgentEmailAvailability blocks reserved names and returns non-enumerating suggestions when taken', async () => {
    const svc = new InboxService();
    const provider = makeProvider();
    vi.spyOn(svc as unknown as { resolveSystemUser: () => Promise<UserInfo> }, 'resolveSystemUser').mockResolvedValue(
      OWNER_USER,
    );

    const reserved = await svc.CheckAgentEmailAvailability(provider, OWNER_USER, {
      LocalPart: 'postmaster',
      Domain: 'agents.example.org',
    });
    expect(reserved.Available).toBe(false);
    expect(reserved.Reason).toBe('reserved');

    // Mock RunView: pepper@agents.example.org is taken on MJ: AI Agents
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
        if (
          params.EntityName === 'MJ: AI Agents' &&
          params.ExtraFilter?.includes('pepper@agents.example.org')
        ) {
          return { Success: true, Results: [{ ID: PEPPER_AGENT_ID }] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const taken = await svc.CheckAgentEmailAvailability(provider, OWNER_USER, {
      LocalPart: 'Pepper',
      Domain: 'agents.example.org',
    });
    expect(taken.Available).toBe(false);
    expect(taken.Reason).toBe('taken');
    expect(taken.Message).not.toContain('Alex');
    expect(taken.Message).not.toContain(PEPPER_AGENT_ID);
    expect(taken.Suggestions).toContain('pepper-alex@agents.example.org');

    const free = await svc.CheckAgentEmailAvailability(provider, OWNER_USER, {
      LocalPart: 'pepper-alex',
      Domain: 'agents.example.org',
    });
    expect(free.Available).toBe(true);
    expect(free.NormalizedAddress).toBe('pepper-alex@agents.example.org');
  });

  it('loadAgentOwnedAccountIds discovers AgentID accounts and GetViewCounts excludes them by default', async () => {
    const svc = new InboxService();
    const provider = makeProvider();
    const filtersCaptured: string[] = [];

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
        if (params.EntityName === 'MJ: Inbox Accounts') {
          return {
            Success: true,
            Results: [
              { ID: PERSONAL_ACCOUNT_ID, IsActive: true, AgentID: null },
              { ID: AGENT_ACCOUNT_ID, IsActive: true, AgentID: PEPPER_AGENT_ID },
            ],
          };
        }
        if (params.EntityName === 'MJ: Inbox Threads') {
          filtersCaptured.push(params.ExtraFilter ?? '');
          return { Success: true, TotalRowCount: 2, Results: [] };
        }
        return { Success: true, Results: [], TotalRowCount: 0 };
      }),
      RunViews: vi.fn(async (reqs: Array<{ EntityName: string; ExtraFilter?: string }>) =>
        reqs.map((r) => {
          if (r.EntityName === 'MJ: Inbox Threads') {
            filtersCaptured.push(r.ExtraFilter ?? '');
          }
          return { Success: true, TotalRowCount: 1, Results: [] };
        }),
      ),
    } as unknown as RunView);

    vi.spyOn(
      svc as unknown as { loadSharedAccountPartition: () => Promise<{ AuthorizedIDs: string[]; UnauthorizedIDs: string[] }> },
      'loadSharedAccountPartition',
    ).mockResolvedValue({ AuthorizedIDs: [], UnauthorizedIDs: [], AllIDs: [] });
    vi.spyOn(
      svc as unknown as {
        resolveDriverAccessExclusions: () => Promise<{
          ProvenanceByAccount: Map<string, unknown>;
          ExcludedAccountIds: Set<string>;
          ExcludedThreadIds: Set<string>;
          Clauses: string[];
          AllCandidateAccountsExcluded: boolean;
        }>;
      },
      'resolveDriverAccessExclusions',
    ).mockResolvedValue({
      ProvenanceByAccount: new Map(),
      ExcludedAccountIds: new Set(),
      ExcludedThreadIds: new Set(),
      Clauses: [],
      AllCandidateAccountsExcluded: false,
    });

    // 1. Default GetViewCounts (no AccountID) MUST exclude AGENT_ACCOUNT_ID
    await svc.GetViewCounts(provider, OWNER_USER, {});
    expect(filtersCaptured.some((f) => f.includes(`AccountID NOT IN ('${AGENT_ACCOUNT_ID}')`))).toBe(true);

    // 2. Explicit AccountID = AGENT_ACCOUNT_ID MUST scope TO AGENT_ACCOUNT_ID without excluding it
    filtersCaptured.length = 0;
    await svc.GetViewCounts(provider, OWNER_USER, { AccountID: AGENT_ACCOUNT_ID });
    expect(filtersCaptured.some((f) => f.includes(`AccountID NOT IN ('${AGENT_ACCOUNT_ID}')`))).toBe(false);
    expect(filtersCaptured.some((f) => f.includes(`AccountID = '${AGENT_ACCOUNT_ID}'`))).toBe(true);
  });

  it('ignores unauthorized ExcludeAgentID for non-owners to prevent cross-agent enumeration', async () => {
    const svc = new InboxService();
    const provider = makeProvider();
    const OTHER_OWNER_ID = '99999999-9999-4999-8999-999999999999';
    vi.spyOn(svc as unknown as { resolveSystemUser: () => Promise<UserInfo> }, 'resolveSystemUser').mockResolvedValue(
      OWNER_USER,
    );

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; Fields?: string[] }) => {
        if (params.EntityName === 'MJ: AI Agents' && params.Fields?.includes('OwnerUserID')) {
          return { Success: true, Results: [{ ID: PEPPER_AGENT_ID, OwnerUserID: OTHER_OWNER_ID }] };
        }
        if (
          params.EntityName === 'MJ: AI Agents' &&
          params.ExtraFilter?.includes('pepper@agents.example.org') &&
          !params.ExtraFilter.includes(`ID <> '${PEPPER_AGENT_ID}'`)
        ) {
          return { Success: true, Results: [{ ID: PEPPER_AGENT_ID }] };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    const res = await svc.CheckAgentEmailAvailability(provider, OWNER_USER, {
      LocalPart: 'pepper',
      Domain: 'agents.example.org',
      ExcludeAgentID: PEPPER_AGENT_ID,
    });
    expect(res.Available).toBe(false);
    expect(res.Reason).toBe('taken');
  });
});
