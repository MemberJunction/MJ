import { useMemo, useRef, useState } from 'react';
import {
  BuildRecordPreviewData,
  type RecordPreviewEntityDescriptor,
  type RecordPreviewFieldDescriptor,
} from '@memberjunction/record-preview-core';
import {
  CreateFailClosedGovernancePolicy,
  NormalizeInboxLayoutPrefs,
  type InboxEntityLinkModel,
  type InboxHovercardModel,
  type InboxRecordPreviewSaveRequest,
  type InboxRecordPreviewSaveResult,
  type InboxSlotContributionModel,
  type InboxWorkspaceData,
} from '@memberjunction/inbox-core';
import { InboxIdsEqual, type InboxWorkspaceControllerCallbacks } from '@memberjunction/inbox-core/dom';
import { MJInboxWorkspace } from '@memberjunction/inbox-react';
import type { ShowcaseEventRecord } from './DisplayStage.js';

/** Optional showcase agent demo switcher modes. Pure Primitive ('none') is always the default. */
export type InboxDemoAgentMode = 'none' | 'briefing' | 'izzy' | 'all';

function buildAgentSlots(mode: InboxDemoAgentMode): InboxSlotContributionModel[] {
  if (mode === 'none') {
    return [];
  }
  const slots: InboxSlotContributionModel[] = [];
  if (mode === 'briefing' || mode === 'all') {
    slots.push({
      ExtensionDriverClass: 'MorningBriefingAgentExtension',
      Slot: 'TopBannerSlot',
      Title: 'Morning Briefing · 2 Priority Threads',
      Summary: 'Elena Vance renewal requires confirmation; Community Forum DM from Marcus Reid awaits response.',
      Severity: 'Info',
    });
  }
  if (mode === 'izzy' || mode === 'all') {
    slots.push({
      ExtensionDriverClass: 'IzzyMemberServicesAgentExtension',
      Slot: 'InlineThreadSlot',
      Title: 'Izzy Member Services · Active Gold Member',
      Summary: 'Member since 2019 · Renewal paid through Q4 · Draft prepared for human review.',
      ActionLabel: 'Insert Draft into Composer',
      ActionDraftText:
        'Hi Elena — thanks for reaching out. Your Gold Membership renewal invoice is confirmed and active through Q4. Please let me know if you need an updated receipt!',
    });
  }
  if (mode === 'all') {
    slots.push({
      ExtensionDriverClass: 'DealDeskAgentExtension',
      Slot: 'RightRailSlot',
      Title: 'Deal Desk Context',
      Summary: 'Zero-coupling RightRailSlot contribution mounted strictly above the Inbox primitive.',
      Metrics: [
        { Label: 'Renewal Value', Value: '$12,500' },
        { Label: 'Health', Value: 'Green' },
      ],
    });
  }
  return slots;
}

function buildShowcaseInboxData(agentMode: InboxDemoAgentMode): InboxWorkspaceData {
  return {
    ChannelTypes: [
      {
        ID: 'ch-outlook',
        Name: 'Outlook',
        DisplayName: 'Outlook Mail',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        AuthMode: 'OAuthDelegated',
        Icon: 'fa-solid fa-envelope',
        IsActive: true,
        Capabilities: {
          Shape: 'Mail',
          SupportsRichHtml: true,
          SupportsThreads: true,
          SupportsAttachments: true,
          ReadStateMode: 'Bidirectional',
          CachePolicy: 'EncryptedBodyCache',
          ExternalAudienceAware: true,
        },
      },
      {
        ID: 'ch-collab',
        Name: 'MJ Collaboration',
        DisplayName: 'MJ Collaboration',
        DriverClass: 'MJCollaboration',
        Category: 'FirstParty',
        AuthMode: 'NativeMJAuth',
        Icon: 'fa-solid fa-comments',
        IsActive: true,
        Capabilities: {
          Shape: 'Conversation',
          SupportsRichHtml: true,
          SupportsThreads: true,
          SupportsAttachments: true,
          ReadStateMode: 'Bidirectional',
          CachePolicy: 'NoCache',
          ExternalAudienceAware: false,
        },
      },
      {
        ID: 'ch-community',
        Name: 'BizApps Community Forum',
        DisplayName: 'Community Forum DMs',
        DriverClass: 'BizAppsCommunityForum',
        Category: 'OpenApp',
        AuthMode: 'NativeMJAuth',
        Icon: 'fa-solid fa-users',
        IsActive: true,
        Capabilities: {
          Shape: 'Conversation',
          SupportsRichHtml: true,
          SupportsThreads: true,
          SupportsAttachments: true,
          ReadStateMode: 'Bidirectional',
          CachePolicy: 'NoCache',
          ExternalAudienceAware: true,
        },
      },
    ],
    Accounts: [
      {
        ID: 'acct-outlook-1',
        ChannelTypeID: 'ch-outlook',
        ChannelTypeName: 'Outlook',
        DriverClass: 'OutlookGraph',
        Category: 'FirstParty',
        DisplayLabel: 'Work Outlook',
        AddressOrHandle: 'alex.morgan@northstar.example',
        AccountScope: 'Personal',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
      {
        ID: 'acct-collab-1',
        ChannelTypeID: 'ch-collab',
        ChannelTypeName: 'MJ Collaboration',
        DriverClass: 'MJCollaboration',
        Category: 'FirstParty',
        DisplayLabel: 'MJ Spaces',
        AddressOrHandle: '@alex',
        AccountScope: 'NativeVirtual',
        HealthStatus: 'Healthy',
        IsActive: true,
      },
    ],
    Threads: [
      {
        ID: 'showcase-thread-1',
        AccountID: 'acct-outlook-1',
        ChannelTypeID: 'ch-outlook',
        ChannelDisplayName: 'Outlook Mail',
        ChannelDriverClass: 'OutlookGraph',
        ChannelCategory: 'FirstParty',
        ChannelShape: 'Mail',
        Subject: 'Q1 Association Membership Renewal & Invoice',
        Snippet: 'Hi Alex, confirming our $12,500.00 renewal for Meridian Association (tax ref SSN 123-45-6789).',
        SenderName: 'Elena Vance',
        SenderAddress: 'elena@meridian-assoc.org',
        Participants: [
          { Name: 'Elena Vance', Address: 'elena@meridian-assoc.org', Role: 'To', IsExternal: true },
          { Name: 'Jordan Patel', Address: 'jordan.patel@northstar.example', Role: 'CC', IsExternal: false },
        ],
        LastActivityAt: '2026-12-25T11:30:00.000Z',
        Status: 'Open',
        IsRead: false,
        IsStarred: true,
        NeedsReply: true,
        IsExternalAudience: true,
        HasSentMessage: true,
        MessageCount: 2,
        MessagesPerHour: 1,
        MentionsCurrentUser: true,
        Tags: ['Renewals'],
        PromotionState: 'None',
        EntityLinks: [
          {
            ID: 'showcase-link-1',
            ThreadID: 'showcase-thread-1',
            MessageID: 'showcase-msg-1',
            EntityID: 'ent-organizations',
            EntityName: 'Organizations',
            RecordID: 'org-meridian',
            DisplayName: 'Meridian Association',
            MatchedText: 'Meridian Association',
            State: 'Confirmed',
          },
        ],
        Messages: [
          {
            ID: 'showcase-msg-intro',
            ThreadID: 'showcase-thread-1',
            MessageKind: 'Original',
            Direction: 'Outbound',
            SenderName: 'Alex',
            SenderAddress: 'alex.morgan@northstar.example',
            Recipients: [{ Name: 'Elena Vance', Address: 'elena@meridian-assoc.org', Role: 'To', IsExternal: true }],
            Subject: 'Q1 Association Membership Renewal & Invoice',
            BodyPlainText: 'Hi Elena, could you confirm the renewal amount before I send the Q1 invoice?',
            SentOrReceivedAt: '2026-12-24T16:15:00.000Z',
            IsExternalAudience: true,
          },
          {
            ID: 'showcase-msg-1',
            ThreadID: 'showcase-thread-1',
            MessageKind: 'Reply',
            Direction: 'Inbound',
            SenderName: 'Elena Vance',
            SenderAddress: 'elena@meridian-assoc.org',
            Recipients: [{ Name: 'Alex', Address: 'alex.morgan@northstar.example', Role: 'To', IsExternal: false }],
            Subject: 'Q1 Association Membership Renewal & Invoice',
            BodyPlainText:
              'Hi Alex,\n\nConfirming our $12,500.00 renewal for Meridian Association. Note: our temporary onboarding form included SSN 123-45-6789 which should be redacted before any team snapshot.\n\nBest,\nElena',
            SentOrReceivedAt: '2026-12-25T11:30:00.000Z',
            IsExternalAudience: true,
            Attachments: [
              {
                ID: 'att-1',
                FileName: 'Meridian-Q1-Renewal.pdf',
                ContentType: 'application/pdf',
                SizeBytes: 248_000,
                ScanStatus: 'Clean',
              },
            ],
          },
        ],
      },
      {
        ID: 'showcase-thread-2',
        AccountID: 'acct-collab-1',
        ChannelTypeID: 'ch-community',
        ChannelDisplayName: 'Community Forum DMs',
        ChannelDriverClass: 'BizAppsCommunityForum',
        ChannelCategory: 'OpenApp',
        ChannelShape: 'Conversation',
        Subject: 'Speaker Slide Upload Question — Annual Summit',
        Snippet: 'Where should keynote speakers upload their final slide decks before Friday?',
        SenderName: 'Marcus Reid',
        SenderAddress: 'mreid@summit-speakers.org',
        Participants: [
          { Name: 'Marcus Reid', Address: 'mreid@summit-speakers.org', Role: 'To', IsExternal: true },
        ],
        LastActivityAt: '2026-12-25T09:15:00.000Z',
        Status: 'Open',
        IsRead: true,
        IsStarred: false,
        NeedsReply: true,
        IsExternalAudience: true,
        HasSentMessage: false,
        MessageCount: 1,
        MessagesPerHour: 1,
        MentionsCurrentUser: true,
        Tags: ['Events'],
        PromotionState: 'Private Link',
        EntityLinks: [],
        Messages: [
          {
            ID: 'showcase-msg-2',
            ThreadID: 'showcase-thread-2',
            MessageKind: 'Original',
            Direction: 'Inbound',
            SenderName: 'Marcus Reid',
            SenderAddress: 'mreid@summit-speakers.org',
            Recipients: [{ Name: 'Alex', Address: 'alex.morgan@northstar.example', Role: 'To', IsExternal: false }],
            Subject: 'Speaker Slide Upload Question — Annual Summit',
            BodyPlainText:
              'Hi team, where should keynote speakers upload their final slide decks before Friday afternoon?',
            SentOrReceivedAt: '2026-12-25T09:15:00.000Z',
            IsExternalAudience: true,
          },
        ],
      },
    ],
    Rules: [
      {
        ID: 'showcase-rule-1',
        Name: 'Tag Renewal Inquiries',
        Scope: 'Org Lock',
        Priority: 10,
        ConditionField: 'SubjectContains',
        ConditionValue: 'renewal',
        ActionType: 'AddTags',
        ActionValue: 'Renewals',
        IsActive: true,
      },
    ],
    Governance: {
      EffectivePolicy: {
        ...CreateFailClosedGovernancePolicy(),
        InternalDomains: ['northstar.example'],
      },
      LockedByTier: {
        AllowExternalAutoSend: 'Organization',
        RequireApprovalForExternal: 'Organization',
        UndoWindowSeconds: 'Organization',
      },
      AppliedPolicyIDs: ['org-policy-showcase'],
    },
    PromotionSinks: [
      {
        ID: 'sink-core',
        Name: 'Core Snapshot',
        DisplayName: 'Core Inbox Snapshot',
        DriverClass: 'CoreInboxSnapshot',
        SupportsRedaction: true,
        SupportsWORM: false,
      },
      {
        ID: 'sink-activity',
        Name: 'BizApps Activity',
        DisplayName: 'BizApps Activity Timeline',
        DriverClass: 'BizAppsActivity',
        SupportsRedaction: true,
        SupportsWORM: true,
      },
    ],
    PromotionTargets: [
      {
        EntityID: 'ent-organizations',
        EntityName: 'Organizations',
        RecordID: 'org-meridian',
        DisplayName: 'Meridian Association',
      },
    ],
    RecipientCandidates: [
      {
        ID: 'rc-1',
        Name: 'Elena Vance',
        Address: 'elena@meridian-assoc.org',
        Organization: 'Meridian Association',
        IsExternal: true,
      },
      {
        ID: 'rc-2',
        Name: 'Jordan Patel',
        Address: 'jordan.patel@northstar.example',
        Organization: 'Northstar Industrial',
        IsExternal: false,
      },
    ],
    TriagePromptOptions: [
      { ID: 'prompt-triage-fast', Name: 'Inbox: Fast Triage (Haiku)' },
      { ID: 'prompt-triage-deep', Name: 'Inbox: Deep Triage (Sonnet)' },
    ],
    DraftPromptOptions: [
      { ID: 'prompt-draft-concise', Name: 'Inbox: Concise Draft Reply' },
      { ID: 'prompt-draft-member', Name: 'Inbox: Member Services Draft' },
    ],
    SlotContributions: buildAgentSlots(agentMode),
  };
}

const SHOWCASE_ORG_FIELDS: RecordPreviewFieldDescriptor[] = [
  { Name: 'Name', DisplayNameOrName: 'Name', TSType: 'string' },
  { Name: 'Website', DisplayNameOrName: 'Website', TSType: 'string' },
  { Name: 'City', DisplayNameOrName: 'City', TSType: 'string' },
  { Name: 'RenewalValue', DisplayNameOrName: 'Renewal Value', TSType: 'string' },
  {
    Name: 'Status',
    DisplayNameOrName: 'Status',
    TSType: 'string',
    EntityFieldValues: [{ Value: 'Active' }, { Value: 'Pending Renewal' }, { Value: 'Paused' }],
  },
];

const SHOWCASE_ORG_ENTITY: RecordPreviewEntityDescriptor = {
  Name: 'Organizations',
  DisplayNameOrName: 'Organization',
  Icon: 'fa-solid fa-building',
  NameField: SHOWCASE_ORG_FIELDS[0],
  Fields: SHOWCASE_ORG_FIELDS,
  AllowUpdateAPI: true,
  UserPermissions: { CanUpdate: true },
};

/** Live L5R showcase tab exercising `<MJInboxWorkspace />` in Light & Dark modes. */
export function InboxShowcaseTab({ OnRecordEvent }: { OnRecordEvent?: (entry: ShowcaseEventRecord) => void } = {}) {
  const [layout, setLayout] = useState(() => NormalizeInboxLayoutPrefs());
  const recordDialog = useRef<HTMLDialogElement>(null);
  const [accounts, setAccounts] = useState(() => buildShowcaseInboxData('none').Accounts);
  const [agentMode, setAgentMode] = useState<InboxDemoAgentMode>('none');
  const [orgRecord, setOrgRecord] = useState<Record<string, string | number | boolean | null>>({
    Name: 'Meridian Association',
    Website: 'https://meridian-assoc.org',
    City: 'Chicago',
    RenewalValue: '$12,500',
    Status: 'Active',
  });

  const workspaceData = useMemo(() => {
    const base = buildShowcaseInboxData(agentMode);
    const orgName = String(orgRecord['Name'] ?? 'Meridian Association');
    return {
      ...base,
      Accounts: accounts,
      Threads: base.Threads.map((thread) => ({
        ...thread,
        EntityLinks: thread.EntityLinks.map((link) =>
          InboxIdsEqual(link.RecordID, 'org-meridian') ? {
            ...link, DisplayName: orgName,
            Preview: BuildRecordPreviewData(SHOWCASE_ORG_ENTITY, link.RecordID, orgRecord),
          } : link,
        ),
      })),
    };
  }, [agentMode, accounts, orgRecord]);

  const callbacks = useMemo<InboxWorkspaceControllerCallbacks>(
    () => ({
      OnListAccountFolders: async accountID => ({
        Success: true,
        IncludedFolders: accounts.find(account => InboxIdsEqual(account.ID, accountID))?.IncludedFolders ?? ['Inbox'],
        Folders: ['Inbox', 'Archive', 'Board & Legal', 'Drafts', 'Sent'].map(Name => ({
          ID: Name, Name, DisplayName: Name,
        })),
      }),
      OnUpdateAccountSyncPolicy: async request => {
        setAccounts(previous => previous.map(account =>
          InboxIdsEqual(account.ID, request.AccountID)
            ? {
                ...account,
                IsActive: request.IsActive ?? account.IsActive,
                IncludedFolders: request.IncludedFolders ?? account.IncludedFolders,
              }
            : account,
        ));
        return { Success: true, ...request };
      },
      OnResolveHovercard: async (link: InboxEntityLinkModel): Promise<InboxHovercardModel> => {
        if (InboxIdsEqual(link.RecordID, 'org-meridian')) {
          const preview = BuildRecordPreviewData(SHOWCASE_ORG_ENTITY, link.RecordID, orgRecord);
          return {
            Allowed: true,
            EntityID: link.EntityID,
            EntityName: link.EntityName,
            RecordID: link.RecordID,
            DisplayName: preview.Title,
            Fields: {
              Website: String(orgRecord['Website'] ?? ''),
              City: String(orgRecord['City'] ?? ''),
              RenewalValue: String(orgRecord['RenewalValue'] ?? ''),
              Status: String(orgRecord['Status'] ?? ''),
            },
            Preview: preview,
          };
        }
        return {
          Allowed: true,
          EntityID: link.EntityID,
          EntityName: link.EntityName,
          RecordID: link.RecordID,
          DisplayName: link.DisplayName,
          Fields: { State: link.State },
        };
      },
      OnRecordOpenRequested: (args) => {
        if (InboxIdsEqual(args.RecordID, 'org-meridian')) recordDialog.current?.showModal();
        OnRecordEvent?.({
          ID: crypto.randomUUID(),
          Timestamp: new Date().toLocaleTimeString(),
          Widget: 'InboxRecordPreview',
          EventName: args.OpenInNewTab ? 'OpenRecordInNewTab' : 'OpenRecord',
          Cancelable: false,
          Canceled: false,
          Detail: JSON.stringify({
            EntityName: args.EntityName,
            RecordID: args.RecordID,
            OpenInNewTab: args.OpenInNewTab,
          }),
        });
      },
      OnSaveRecordPreview: async (
        request: InboxRecordPreviewSaveRequest,
      ): Promise<InboxRecordPreviewSaveResult> => {
        if (!InboxIdsEqual(request.Link.RecordID, 'org-meridian')) {
          return { Success: false, ErrorMessage: 'Record is read-only in showcase mode.' };
        }
        const nextRow: Record<string, string | number | boolean | null> = {
          ...orgRecord,
          ...request.UpdatedFields,
        };
        setOrgRecord(nextRow);
        const preview = BuildRecordPreviewData(SHOWCASE_ORG_ENTITY, request.Link.RecordID, nextRow);
        return { Success: true, Preview: preview };
      },
    }),
    [accounts, orgRecord, OnRecordEvent],
  );

  return (
    <section
      style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%' }}
      aria-label="Inbox React Showcase"
      data-testid="showcase-inbox-tab"
    >
      <div
        className="showcase-stage-summary"
        style={{ justifyContent: 'space-between', alignItems: 'center' }}
      >
        <span>
          <strong>L1R React Parity:</strong> <code>&lt;MJInboxWorkspace /&gt;</code> mounting{' '}
          <code>@memberjunction/inbox-core/dom</code> (Pure Primitive default = 0px AI chrome)
        </span>
        <div className="showcase-segmented" role="group" aria-label="Optional Agent Slot Demo">
          {(
            [
              { Key: 'none', Label: 'Agents: None (0px)' },
              { Key: 'briefing', Label: '+ Morning Briefing' },
              { Key: 'izzy', Label: '+ Izzy Member' },
              { Key: 'all', Label: '+ All 3 Slots' },
            ] as const
          ).map((item) => (
            <button
              key={item.Key}
              type="button"
              className="showcase-segmented-btn"
              aria-pressed={agentMode === item.Key}
              onClick={() => setAgentMode(item.Key)}
              data-testid={`inbox-demo-agent-${item.Key}`}
            >
              {item.Label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <MJInboxWorkspace
          Data={workspaceData}
          LayoutPrefs={layout}
          OnLayoutChange={setLayout}
          Callbacks={callbacks}
          CurrentUserAddress="alex.morgan@northstar.example"
        />
      </div>
      <dialog
        ref={recordDialog}
        aria-label="Organization details"
        style={{
          background: 'var(--mj-bg-surface-elevated)', color: 'var(--mj-text-primary)',
          border: '1px solid var(--mj-border-default)', borderRadius: 'var(--mj-radius-lg)',
          padding: 24, boxShadow: 'var(--mj-shadow-lg)',
        }}
      >
        <strong>{orgRecord['Name']}</strong>
        <dl>
          {BuildRecordPreviewData(SHOWCASE_ORG_ENTITY, 'org-meridian', orgRecord).Fields.map(field => (
            <div key={field.Label}><dt>{field.Label}</dt><dd>{field.Value}</dd></div>
          ))}
        </dl>
        <form method="dialog"><button type="submit" className="showcase-segmented-btn">Close</button></form>
      </dialog>
    </section>
  );
}
