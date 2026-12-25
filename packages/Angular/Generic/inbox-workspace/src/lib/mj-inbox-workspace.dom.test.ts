import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpResult, UserInfo } from '@memberjunction/core';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJInboxConnectedWorkspaceComponent } from './mj-inbox-connected-workspace.component';
import { MJInboxRecordTimelineComponent } from './mj-inbox-record-timeline.component';

function createMockProvider(
  routeHandler: (key: string, input: Record<string, unknown>) => Promise<RemoteOpResult<unknown>>,
): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-1', Name: 'Test User', Email: 'test@acme.internal' } as UserInfo,
    EntityByName: (name: string) =>
      name === 'Members' ? ({ ID: 'ent-members', Name: 'Members' } as ReturnType<IMetadataProvider['EntityByName']>) : undefined,
    RouteOperation: vi.fn(routeHandler),
    RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
  } as unknown as IMetadataProvider;
}

describe('@memberjunction/ng-inbox-workspace (L3A)', () => {
  it('loads workspace via RO-3 operations through ProviderToUse and hydrates threads', async () => {
    const provider = createMockProvider(async (key) => {
      switch (key) {
        case 'Inbox.ListChannels':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                { ID: 'ch-1', Name: 'Outlook', DisplayName: 'Outlook Mail', DriverClass: 'OutlookGraph', Category: 'FirstParty', AuthMode: 'OAuthDelegated', IsActive: true, CapabilitiesJSON: '{"Shape":"Mail"}' },
              ]),
              AccountsJSON: JSON.stringify([
                { ID: 'acct-1', ChannelTypeID: 'ch-1', DisplayLabel: 'Work Mail', AddressOrHandle: 'test@acme.internal', AccountScope: 'Personal', HealthStatus: 'Healthy', IsActive: true },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        case 'Inbox.ListThreads':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                { ID: 't-1', AccountID: 'acct-1', Subject: 'Welcome Thread', Snippet: 'Hello world', LastSenderName: 'Alice', LastSenderAddress: 'alice@acme.internal', Status: 'Open', IsRead: false },
              ]),
              TotalCount: 1,
            },
          };
        case 'Inbox.GetThread':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: '{}',
              MessagesJSON: JSON.stringify([
                { ID: 'm-1', ThreadID: 't-1', MessageKind: 'Original', Direction: 'Inbound', SenderName: 'Alice', SenderAddress: 'alice@acme.internal', Subject: 'Welcome Thread', BodyPlainText: 'Hello world body', ReceivedAt: '2026-12-25T10:00:00.000Z' },
              ]),
              LinksJSON: '[]',
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
              AudienceHash: 'aud_server_1',
            },
          };
        case 'Inbox.ListRules':
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        case 'Inbox.GetEffectiveGovernancePolicy':
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              EffectivePolicyJSON: JSON.stringify({ AllowAgentDrafting: true, UndoWindowSeconds: 10 }),
              LockedByTierJSON: JSON.stringify({ AllowExternalAutoSend: 'Organization' }),
              AppliedPolicyIDsJSON: '["org-1"]',
            },
          };
        case 'Inbox.GetAgentSlotContributions':
          return { Success: true, ResultCode: 'SUCCESS', Output: { ContributionsJSON: '[]', EnabledExtensionCount: 0 } };
        default:
          return { Success: true, ResultCode: 'SUCCESS', Output: { Success: true } };
      }
    });

    const fixture = RenderComponentFixture(MJInboxConnectedWorkspaceComponent, {
      imports: [MJInboxConnectedWorkspaceComponent],
      inputs: { Provider: provider },
    });
    await fixture.componentInstance.Refresh();
    fixture.detectChanges();

    expect(fixture.componentInstance.WorkspaceData.Threads).toHaveLength(1);
    expect(fixture.componentInstance.WorkspaceData.Threads[0]?.Messages).toHaveLength(1);
    expect(fixture.componentInstance.WorkspaceData.SlotContributions).toHaveLength(0);
    fixture.destroy();
  });

  it('renders redacted Shared Snapshots in <mj-inbox-record-timeline> and emits ThreadOpenRequested', async () => {
    const provider = createMockProvider(async (key) => {
      if (key === 'Inbox.ListSnapshotsForRecord') {
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            Allowed: true,
            SnapshotsJSON: JSON.stringify([
              {
                ID: 'snap-1',
                ThreadID: 'thread-99',
                Subject: 'Renewal Confirmed',
                RedactedSnippet: 'SSN [REDACTED: SSN] confirmed.',
                ChannelDisplayName: 'Outlook Mail',
                PromotedByName: 'Alex',
                PromotedAt: '2026-12-25T10:00:00.000Z',
                SinkDriverClass: 'CoreInboxSnapshot',
                RedactionCount: 1,
              },
            ]),
          },
        };
      }
      return { Success: true, ResultCode: 'SUCCESS', Output: {} };
    });

    const fixture = RenderComponentFixture(MJInboxRecordTimelineComponent, {
      imports: [MJInboxRecordTimelineComponent],
      inputs: { Provider: provider, EntityName: 'Members', RecordID: 'rec-101' },
    });
    const comp = fixture.componentInstance;

    let openedThreadId = '';
    comp.ThreadOpenRequested.subscribe((e) => {
      openedThreadId = e.ThreadID;
    });

    await comp.LoadSnapshots();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Renewal Confirmed');
    expect(el.textContent).toContain('[REDACTED: SSN]');
    el.querySelector<HTMLButtonElement>('[data-testid="inbox-timeline-open-snap-1"]')!.click();
    expect(openedThreadId).toBe('thread-99');
    fixture.destroy();
  });
});
