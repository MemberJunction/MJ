import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RemoteOpResult } from '@memberjunction/core';
import { InboxRemoteDataAdapter } from './inbox-remote-adapter';
import { MJInboxConnectedWorkspaceComponent } from './mj-inbox-connected-workspace.component';

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe('Axis 5 L3A Integration: InboxRemoteDataAdapter & MJInboxConnectedWorkspaceComponent', () => {
  it('routes ListMessageActions and ExecuteMessageAction through the bound provider and refreshes Connected Records', async () => {
    const threadId = '11111111-1111-4111-8111-111111111111';
    const accountId = '22222222-2222-4222-8222-222222222222';
    const channelId = '33333333-3333-4333-8333-333333333333';
    const msgId = '44444444-4444-4444-8444-444444444444';
    const dealEntityId = '55555555-5555-4555-8555-555555555555';
    const dealRecordId = '66666666-6666-4666-8666-666666666666';

    let dealBound = false;
    let getThreadCalls = 0;
    let listActionsCalls = 0;

    const provider = {
      Entities: [
        { ID: dealEntityId, Name: 'MJ_BizApps_Sales: Deals', PrimaryKeys: [{ Name: 'ID' }], Fields: [] },
      ],
      EntityByName: (name: string) =>
        name === 'MJ_BizApps_Sales: Deals'
          ? { ID: dealEntityId, Name: 'MJ_BizApps_Sales: Deals', PrimaryKeys: [{ Name: 'ID' }], Fields: [] }
          : undefined,
      CurrentUser: { ID: 'u-claire', Name: 'Claire Dubois', Email: 'claire.dubois@icf-cheese.example' },
      RunView: vi.fn(async () => ({ Success: true, Results: [], TotalRowCount: 0 })),
      RunViews: vi.fn(async (params: unknown[]) => params.map(() => ({ Success: true, Results: [], TotalRowCount: 0 }))),
      RouteOperation: vi.fn(async (key: string, input: Record<string, unknown>): Promise<RemoteOpResult<unknown>> => {
        if (key === 'Inbox.ListChannels') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ChannelTypesJSON: JSON.stringify([
                {
                  ID: channelId,
                  Name: 'Outlook',
                  DisplayName: 'Outlook Mail',
                  DriverClass: 'OutlookGraph',
                  Category: 'First Party',
                  AuthMode: 'OAuthDelegated',
                  Icon: 'fa-solid fa-envelope',
                  IsActive: true,
                  CapabilitiesJSON: JSON.stringify({ Shape: 'Mail' }),
                },
              ]),
              AccountsJSON: JSON.stringify([
                {
                  ID: accountId,
                  ChannelTypeID: channelId,
                  AccountScope: 'Personal',
                  DisplayLabel: 'Claire ICF',
                  AddressOrHandle: 'claire.dubois@icf-cheese.example',
                  HealthStatus: 'Healthy',
                  IsActive: true,
                },
              ]),
              ConnectedAccountsJSON: '[]',
            },
          };
        }
        if (key === 'Inbox.ListThreads') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              ThreadsJSON: JSON.stringify([
                {
                  ID: threadId,
                  AccountID: accountId,
                  Subject: 'Artisan Creamery 2027 Renewal',
                  Snippet: 'Ready for deal approval.',
                  LastMessageAt: '2026-12-27T14:00:00.000Z',
                  MessageCount: 1,
                  IsRead: false,
                  IsStarred: false,
                  NeedsReply: true,
                  IsExternalAudience: true,
                  Status: 'Open',
                },
              ]),
              ThreadSummariesJSON: JSON.stringify([
                {
                  ThreadID: threadId,
                  SenderName: 'Henri Dubois',
                  SenderAddress: 'henri@artisan-creamery.example',
                  Participants: [],
                  HasSentMessage: false,
                  MessagesPerHour: 1,
                  MentionsCurrentUser: false,
                  Tags: [],
                },
              ]),
              TotalCount: 1,
            },
          };
        }
        if (key === 'Inbox.GetThread') {
          getThreadCalls++;
          const links = dealBound
            ? [
                {
                  ID: 'lnk-deal-1',
                  ThreadID: threadId,
                  MessageID: msgId,
                  TargetEntityID: dealEntityId,
                  TargetEntity: 'MJ_BizApps_Sales: Deals',
                  TargetRecordID: dealRecordId,
                  TargetDisplayName: 'Artisan Creamery 2027 Renewal',
                  State: 'Confirmed',
                  Confidence: 1,
                },
              ]
            : [];
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Found: true,
              ThreadJSON: JSON.stringify({
                ID: threadId,
                AccountID: accountId,
                Subject: 'Artisan Creamery 2027 Renewal',
                Snippet: 'Ready for deal approval.',
                LastMessageAt: '2026-12-27T14:00:00.000Z',
                MessageCount: 1,
                IsRead: false,
                IsStarred: false,
                NeedsReply: true,
                IsExternalAudience: true,
                Status: 'Open',
              }),
              MessagesJSON: JSON.stringify([
                {
                  ID: msgId,
                  ThreadID: threadId,
                  Direction: 'Inbound',
                  MessageKind: 'Original',
                  SenderName: 'Henri Dubois',
                  SenderAddress: 'henri@artisan-creamery.example',
                  RecipientsJSON: '[]',
                  Subject: 'Artisan Creamery 2027 Renewal',
                  BodyPlainText: 'Bonjour Claire, let us finalize the renewal deal.',
                  ReceivedAt: '2026-12-27T14:00:00.000Z',
                  IsDraft: false,
                  OutboxState: 'None',
                },
              ]),
              LinksJSON: JSON.stringify(links),
              ReanchoredLinksJSON: '[]',
              TagsJSON: '[]',
            },
          };
        }
        if (key === 'Inbox.ListRules') {
          return { Success: true, ResultCode: 'SUCCESS', Output: { RulesJSON: '[]' } };
        }
        if (key === 'Inbox.GetEffectiveGovernancePolicy') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
          };
        }
        if (key === 'Inbox.GetAgentSlotContributions') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: { ContributionsJSON: '{}', EnabledExtensionCount: 0 },
          };
        }
        if (key === 'Inbox.ListMessageActions') {
          listActionsCalls++;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ThreadID: String(input['ThreadID'] ?? threadId),
              OffersJSON: JSON.stringify(
                dealBound
                  ? []
                  : [
                      {
                        OfferID: `bind-deal:${dealRecordId}`,
                        ActionKey: 'Sales.BindMessageToOpenDeal',
                        Label: 'Bind to Deal: Artisan Creamery 2027 Renewal (Proposal · $120K)',
                        IconClass: 'fa-solid fa-handshake',
                        Group: 'Link',
                        Priority: 20,
                        AppName: 'Sales',
                      },
                    ],
              ),
            },
          };
        }
        if (key === 'Inbox.ExecuteMessageAction') {
          dealBound = true;
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Success: true,
              ActionKey: String(input['ActionKey']),
              OfferID: String(input['OfferID']),
              Message: 'Bound thread to Artisan Creamery 2027 Renewal',
              RefreshConnectedRecords: true,
              CreatedLinksJSON: JSON.stringify([
                {
                  LinkID: 'lnk-deal-1',
                  EntityID: dealEntityId,
                  EntityName: 'MJ_BizApps_Sales: Deals',
                  RecordID: dealRecordId,
                  DisplayName: 'Artisan Creamery 2027 Renewal',
                },
              ]),
            },
          };
        }
        if (key === 'Inbox.ResolveEntityHovercard') {
          return {
            Success: true,
            ResultCode: 'SUCCESS',
            Output: {
              Allowed: true,
              EntityName: 'MJ_BizApps_Sales: Deals',
              RecordID: dealRecordId,
              DisplayName: 'Artisan Creamery 2027 Renewal',
              FieldsJSON: JSON.stringify({ Stage: 'Proposal', Amount: '$120,000' }),
            },
          };
        }
        return { Success: true, ResultCode: 'SUCCESS', Output: {} };
      }),
    } as unknown as IMetadataProvider;

    // 1. Direct adapter test
    const adapter = new InboxRemoteDataAdapter(provider);
    const listed = await adapter.ListMessageActions(threadId);
    expect(listed.Success).toBe(true);
    expect(listed.Offers).toHaveLength(1);
    expect(listed.Offers[0]?.AppName).toBe('Sales');

    // 2. Full L3A component round-trip: click Suggested Action -> refreshes Connected Records + removes offer
    const fixture = TestBed.createComponent(MJInboxConnectedWorkspaceComponent);
    fixture.componentInstance.Provider = provider;
    fixture.detectChanges();
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    const actionBtn = el.querySelector<HTMLButtonElement>(
      `[data-testid="inbox-suggested-action-bind-deal:${dealRecordId}"]`,
    );
    expect(actionBtn).toBeTruthy();

    const getThreadBefore = getThreadCalls;
    const listActionsBefore = listActionsCalls;
    actionBtn!.click();
    await flushMicrotasks();
    await flushMicrotasks();
    fixture.detectChanges();

    expect(getThreadCalls).toBeGreaterThan(getThreadBefore);
    expect(listActionsCalls).toBeGreaterThan(listActionsBefore);
    expect(el.querySelector('[data-testid="inbox-record-lnk-deal-1"]')).toBeTruthy();
    expect(el.querySelector(`[data-testid="inbox-suggested-action-bind-deal:${dealRecordId}"]`)).toBeNull();
    fixture.destroy();
  });
});
