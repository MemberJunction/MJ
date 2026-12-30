import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, UserInfo, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { BaseGraphContributor, GraphContributorRegistry, IsPrivatePersonalEntityName } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { InboxGraphContributor, RegisterInboxGraphContributor } from '../graph/inbox-graph-contributor.js';

import { SEMANTIC_SPAN_RESOLVER_ID } from '../registries/semantic-span-types.js';

const ALICE_ID = 'AAAAAAAA-1111-4111-8111-000000000001';
const THR_1_ID = '11111111-1111-4111-8111-000000000001';
const THR_2_ID = '22222222-2222-4222-8222-000000000002';

function makeProvider(): IMetadataProvider {
  const entities = [
    new EntityInfo({ ID: 'e-acct', Name: 'MJ: Inbox Accounts', BaseTable: 'InboxAccount', BaseView: 'vwInboxAccounts' }),
    new EntityInfo({ ID: 'e-ct', Name: 'MJ: Inbox Channel Types', BaseTable: 'InboxChannelType', BaseView: 'vwInboxChannelTypes' }),
    new EntityInfo({ ID: 'e-thr', Name: 'MJ: Inbox Threads', BaseTable: 'InboxThread', BaseView: 'vwInboxThreads' }),
    new EntityInfo({ ID: 'e-msg', Name: 'MJ: Inbox Messages', BaseTable: 'InboxMessage', BaseView: 'vwInboxMessages' }),
    new EntityInfo({ ID: 'e-lnk', Name: 'MJ: Inbox Entity Links', BaseTable: 'InboxEntityLink', BaseView: 'vwInboxEntityLinks' }),
  ];
  return {
    Entities: entities,
    EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()),
    RunView: vi.fn(async (params: RunViewParams) => {
      if (params.EntityName === 'MJ: Inbox Accounts') {
        return {
          Success: true,
          Results: [{ ID: 'acct-icf-cached-1', ChannelTypeID: 'ct-icf-outlook-1' }],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 1,
          ErrorMessage: '',
        };
      }
      if (params.EntityName === 'MJ: Inbox Channel Types') {
        return {
          Success: true,
          Results: [
            {
              ID: 'ct-icf-outlook-1',
              DriverClass: 'OutlookGraph',
              CapabilitiesJSON: JSON.stringify({ CachePolicy: 'EncryptedBodyCache' }),
            },
          ],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 1,
          ErrorMessage: '',
        };
      }
      if (params.EntityName === 'MJ: Inbox Threads') {
        if (params.ExtraFilter?.includes(THR_1_ID)) {
          return {
            Success: true,
            Results: [
              {
                ID: THR_1_ID,
                AccountID: 'acct-icf-cached-1',
                Subject: 'ICF Chapter Renewal Invoice Discrepancy',
                Snippet: 'Contact jane.doe@icf-member.org or 555-867-5309 about SSN 123-45-6789.',
                TriageSummary: 'Member raised billing dispute on ICF credential renewal invoice.',
              },
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
          };
        }
        return {
          Success: true,
          Results: [
            { ID: THR_1_ID, AccountID: 'acct-icf-cached-1', Subject: 'ICF Chapter Renewal Invoice Discrepancy', Snippet: 'Current source thread', TriageSummary: '' },
            { ID: THR_2_ID, AccountID: 'acct-icf-cached-1', Subject: 'Prior Q3 ICF Renewal Billing Fix', Snippet: 'Agreed to credit duplicate renewal invoice.', TriageSummary: 'Prior commitment on billing credit' },
          ],
          RowCount: 2,
          TotalRowCount: 2,
          ExecutionTime: 1,
          ErrorMessage: '',
        };
      }
      if (params.EntityName === 'MJ: Inbox Messages') {
        return {
          Success: true,
          Results: [
            { ID: 'm-1', Subject: 'Re: ICF Chapter Renewal', BodyPlainText: 'Please reach me at alice.private@example.com about duplicate invoice charge.' },
          ],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 1,
          ErrorMessage: '',
        };
      }
      if (params.EntityName === 'MJ: Inbox Entity Links') {
        return {
          Success: true,
          Results: [
            { TargetEntity: 'CRM: Accounts', TargetRecordID: 'acct-icf-1', State: 'Active' },
            { TargetEntity: 'MJ: Files', TargetRecordID: 'suggestion', State: 'Active', ResolverID: SEMANTIC_SPAN_RESOLVER_ID },
            { TargetEntity: 'MJ: Files', TargetRecordID: 'verified', State: 'Confirmed', ResolverID: SEMANTIC_SPAN_RESOLVER_ID },
          ],
          RowCount: 3,
          TotalRowCount: 3,
          ExecutionTime: 1,
          ErrorMessage: '',
        };
      }
      return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' };
    }),
  } as unknown as IMetadataProvider;
}

describe('Contributor #1 — InboxGraphContributor', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('registers into GraphContributorRegistry and ClassFactory with private Inbox entities', () => {
    RegisterInboxGraphContributor();
    expect(MJGlobal.Instance.ClassFactory.GetRegistration(BaseGraphContributor, 'Inbox')).toBeDefined();
    expect(GraphContributorRegistry.Instance.GetContributor('Inbox')).toBeInstanceOf(InboxGraphContributor);
    expect(IsPrivatePersonalEntityName('MJ: Inbox Threads')).toBe(true);
    expect(IsPrivatePersonalEntityName('MJ: Inbox Messages')).toBe(true);
  });

  it('extracts PII-scrubbed query context, seed nodes, and already-linked keys under caller RLS', async () => {
    const provider = makeProvider();
    const alice = new UserInfo(provider, { ID: ALICE_ID, Name: 'Alice', Email: 'alice@icf-example.org', Type: 'User', IsActive: true });
    const contributor = new InboxGraphContributor();

    const ctx = await contributor.ExtractQueryContext(
      { EntityName: 'MJ: Inbox Threads', RecordID: THR_1_ID },
      alice,
      provider,
    );
    expect(ctx).not.toBeNull();
    expect(ctx?.Title).toContain('ICF Chapter Renewal Invoice Discrepancy');
    // PII MUST be scrubbed before search or Decision Model invocation!
    expect(ctx?.Excerpt).not.toContain('jane.doe@icf-member.org');
    expect(ctx?.Excerpt).not.toContain('123-45-6789');
    expect(ctx?.Excerpt).not.toContain('alice.private@example.com');
    expect(ctx?.AlreadyLinkedKeys).toEqual(['crm: accounts|acct-icf-1', 'mj: files|verified']);
    expect(ctx?.SeedNodes).toHaveLength(3);

    // SearchOwnPrivateItems excludes source thread itself and returns prior related thread.
    const privateHits = await contributor.SearchOwnPrivateItems(ctx!, alice, provider, 5);
    expect(privateHits.map((h) => h.RecordID)).toEqual([THR_2_ID]);
    expect(privateHits[0]?.TargetKind).toBe('OwnPrivateItem');
    expect(privateHits[0]?.SourceLane).toBe('ContributorPrivate');
  });
});
