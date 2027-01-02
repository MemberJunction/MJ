import { MJInboxUserViewsModalController } from '../views-advanced-modal.controller';
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  FormatDiscrepancyConflictCountLabel,
  FormatDiscrepancyFieldNoteLabel,
  MJInboxThreadDetailController,
  MJInboxWorkspaceController,
  MJInboxUserViewsModalController,
} from '../index.js';
import { CreateFailClosedGovernancePolicy } from '../../engines/governance-settings.engine.js';
import type {
  InboxFrontDoorContextModel,
  InboxThreadModel,
  InboxUserViewModel,
  InboxWorkspaceData,
} from '../../types/inbox-models.js';

function makeThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'thr-1',
    AccountID: 'acct-1',
    ChannelTypeID: 'ch-1',
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    Subject: 'Are we still on?',
    Snippet: 'Are we still on?',
    SenderName: 'Maya Chen',
    SenderAddress: 'maya@shared-committee.org',
    Participants: [{ Name: 'Maya Chen', Address: 'maya@shared-committee.org', Role: 'From', IsExternal: true }],
    LastActivityAt: '2026-12-27T12:00:00Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: true,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [
      {
        ID: 'lnk-1',
        ThreadID: 'thr-1',
        MessageID: 'msg-1',
        EntityID: 'ent-legal',
        EntityName: 'Legal: Case Notes',
        RecordID: 'rec-legal-1',
        DisplayName: 'Settlement Cap Memo',
        MatchedText: '',
        State: 'Confirmed',
      },
    ],
    Messages: [
      {
        ID: 'msg-1',
        ThreadID: 'thr-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SenderName: 'Maya Chen',
        SenderAddress: 'maya@shared-committee.org',
        Recipients: [],
        Subject: 'Are we still on?',
        BodyPlainText: 'Are we still on?',
        SentOrReceivedAt: '2026-12-27T12:00:00Z',
        IsExternalAudience: true,
        Attachments: [],
        EntityLinks: [],
      },
    ],
    IsHydrated: true,
    ...overrides,
  };
}

describe('Phase 1 & Phase 2 UI — Deterministic Front Door, Disambiguation, Discrepancies, Trap 5 previewCache, and Custom Views', () => {
  it('renders 1-line verified sender fact strip, inline Two-Maya disambiguation picker, and cross-system discrepancy badges', async () => {
    const host = document.createElement('div');
    const inspectorHost = document.createElement('div');
    document.body.append(host, inspectorHost);

    const openRecordSpy = vi.fn();
    const confirmSpy = vi.fn().mockResolvedValue({
      Success: true,
      LinkID: 'lnk-confirmed',
      FrontDoorContext: {
        ThreadID: 'thr-1',
        SenderFactStrip: {
          EntityID: 'ent-contacts',
          EntityName: 'Acme: Member Contacts',
          RecordID: 'maya-1',
          DisplayName: 'Maya Chen',
          SenderAddress: 'maya@shared-committee.org',
          VerificationState: 'Confirmed',
          Facts: [{ FieldName: 'Title', Label: 'Title', Value: 'Board Chair' }],
          SummaryLine: 'Maya Chen · Board Chair · Pacific Foundation',
        },
        SenderDisambiguation: null,
        Discrepancies: [],
        EvaluatedAt: '2026-12-27T12:01:00Z',
      } satisfies InboxFrontDoorContextModel,
    });

    const thread = makeThread({
      FrontDoorContext: {
        ThreadID: 'thr-1',
        SenderFactStrip: null,
        SenderDisambiguation: {
          MessageID: 'msg-1',
          SenderAddress: 'maya@shared-committee.org',
          SenderName: 'Maya Chen',
          Prompt: 'Which Maya Chen?',
          Candidates: [
            {
              EntityID: 'ent-contacts',
              EntityName: 'Acme: Member Contacts',
              RecordID: 'maya-1',
              DisplayName: 'Maya Chen',
              Subtitle: 'Board Chair',
              MatchedEmail: 'maya@shared-committee.org',
              Fields: {},
            },
            {
              EntityID: 'ent-contacts',
              EntityName: 'Acme: Member Contacts',
              RecordID: 'maya-2',
              DisplayName: 'Maya Chen',
              Subtitle: 'Sponsor Lead',
              MatchedEmail: 'maya@shared-committee.org',
              Fields: {},
            },
          ],
        },
        Discrepancies: [
          {
            FieldKey: 'credit_completion',
            Label: 'Credit / Completion conflict',
            Summary: 'Credit / Completion conflict: LMS says "8" vs AMS says "12"',
            Severity: 'Warning',
            Sources: [
              { EntityID: 'ent-lms', EntityName: 'LMS: Member Records', RecordID: 'lms-1', DisplayName: 'Maya Chen', FieldName: 'Credits', Value: '8' },
              { EntityID: 'ent-ams', EntityName: 'AMS: Member Profiles', RecordID: 'ams-1', DisplayName: 'Maya Chen', FieldName: 'Credits', Value: '12' },
            ],
          },
        ],
        EvaluatedAt: '2026-12-27T12:00:00Z',
      },
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      InspectorHost: inspectorHost,
      OnConfirmSenderCandidate: confirmSpy,
      OnRecordOpenRequested: openRecordSpy,
    });
    ctrl.Mount(host);

    // 1. Ambiguous sender shows inline picker and 0px fact strip
    expect(host.querySelector('[data-testid="inbox-sender-fact-strip"]')).toBeNull();
    const picker = host.querySelector('[data-testid="inbox-sender-disambiguation"]');
    expect(picker?.textContent).toContain('Which Maya Chen?');
    // 2. Center header renders a compact single-line warning pill (no duplicate multi-line cards),
    // while right rail renders Connected Records FIRST and tucks discrepancies into a collapsed disclosure by default.
    expect(host.querySelector('[data-testid="inbox-discrepancy-badges"]')).toBeNull();
    expect(host.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(0);
    const centerPill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-discrepancy-pill"]');
    expect(centerPill).not.toBeNull();
    expect(centerPill?.tagName).toBe('BUTTON');
    expect(centerPill?.type).toBe('button');
    expect(centerPill?.textContent).toContain('1 cross-system conflict');
    expect(centerPill?.textContent).not.toContain('conflicts');
    // Right rail disclosure is collapsed by default, and appears AFTER Connected Records list
    const railToggle = inspectorHost.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-discrepancies-toggle"]');
    expect(railToggle).not.toBeNull();
    expect(railToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(railToggle?.textContent).toContain('1 field note');
    const railPanel = inspectorHost.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies"]');
    expect(railPanel).not.toBeNull();
    expect(railPanel?.id).toBe(railToggle?.getAttribute('aria-controls'));
    expect(railPanel?.hidden).toBe(true);
    // Clicking disclosure expands the full detailed amber card inside the right rail in-place
    railToggle!.click();
    expect(railPanel?.hidden).toBe(false);
    expect(railPanel?.textContent).toContain('LMS says "8" vs AMS says "12"');
    expect(inspectorHost.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(1);

    // 3. Click Maya #1 -> confirms and swaps picker for 1-line verified sender fact strip!
    const maya1Btn = host.querySelector('[data-testid="inbox-disambiguate-maya-1"]') as HTMLButtonElement;
    maya1Btn.click();
    await vi.waitFor(() => {
      expect(confirmSpy).toHaveBeenCalledWith({
        ThreadID: 'thr-1',
        MessageID: 'msg-1',
        EntityID: 'ent-contacts',
        RecordID: 'maya-1',
      });
    });

    const strip = host.querySelector('[data-testid="inbox-sender-fact-strip"]');
    expect(strip?.textContent).toContain('Maya Chen · Board Chair · Pacific Foundation');
    expect(host.querySelector('[data-testid="inbox-sender-disambiguation"]')).toBeNull();

    // 4. Clicking the verified sender fact strip opens the linked record
    (host.querySelector('[data-testid="inbox-sender-fact-open"]') as HTMLButtonElement).click();
    expect(openRecordSpy).toHaveBeenCalledTimes(1);

    ctrl.Destroy();
    host.remove();
    inspectorHost.remove();
  });

  it('Trap 5: InvalidatePreviewCache and thread reopen always force fresh live RLS check instead of serving stale revoked previewCache', async () => {
    const host = document.createElement('div');
    const inspectorHost = document.createElement('div');
    document.body.append(host, inspectorHost);

    let revoked = false;
    const resolveHovercard = vi.fn().mockImplementation(async () => {
      if (revoked) {
        return {
          Allowed: false,
          EntityID: 'ent-legal',
          EntityName: 'Legal: Case Notes',
          RecordID: 'rec-legal-1',
          DisplayName: 'Unavailable',
          Fields: {},
          Reason: 'Access revoked',
        };
      }
      return {
        Allowed: true,
        EntityID: 'ent-legal',
        EntityName: 'Legal: Case Notes',
        RecordID: 'rec-legal-1',
        DisplayName: 'Settlement Cap $450k',
        Fields: { CaseTitle: 'Settlement Cap $450k', Status: 'Privileged' },
      };
    });

    const t1 = makeThread();
    const ctrl = new MJInboxThreadDetailController({
      Thread: t1,
      InspectorHost: inspectorHost,
      OnResolveHovercard: resolveHovercard,
    });
    ctrl.Mount(host);

    await vi.waitFor(() => {
      expect(inspectorHost.textContent).toContain('$450k');
    });
    expect(resolveHovercard).toHaveBeenCalledTimes(1);

    // Revoke access + switch away and reopen thread -> previewCache MUST NOT serve stale $450k!
    revoked = true;
    ctrl.Update({ Thread: makeThread({ ID: 'thr-2', EntityLinks: [] }) });
    ctrl.Update({ Thread: t1 });

    await vi.waitFor(() => {
      expect(resolveHovercard).toHaveBeenCalledTimes(2);
      expect(inspectorHost.textContent).not.toContain('$450k');
    });

    ctrl.Destroy();
    host.remove();
    inspectorHost.remove();
  });

  it('tucks Manage / Create Custom Views (MJ: User Views) under Advanced menu and renders custom views in native left rail', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const stdInboxView: InboxUserViewModel = {
      ID: 'view-std-inbox',
      Name: 'Inbox',
      Description: 'Active threads',
      IsStandard: true,
      StandardViewKey: 'inbox',
      IsCustom: false,
      IsShared: true,
      IsDefault: true,
      HasSentOnly: false,
      SmartFilterEnabled: false,
      SmartFilterPrompt: null,
      FilterStateJSON: null,
      WhereClause: "Status = 'Open'",
      SortStateJSON: null,
      CanEdit: false,
    };
    const savedCustomView: InboxUserViewModel = {
      ID: 'view-custom-1',
      Name: 'Urgent Board Replies',
      Description: 'Board follow-ups',
      IsStandard: false,
      StandardViewKey: null,
      IsCustom: true,
      IsShared: false,
      IsDefault: false,
      HasSentOnly: false,
      SmartFilterEnabled: true,
      SmartFilterPrompt: 'Urgent board replies',
      FilterStateJSON: null,
      WhereClause: "TriagePriority = 'Urgent'",
      SortStateJSON: null,
      CanEdit: true,
    };

    const saveSpy = vi.fn().mockResolvedValue({ Success: true, View: savedCustomView });
    const selectSpy = vi.fn();

    const data: InboxWorkspaceData = {
      Threads: [makeThread()],
      ChannelTypes: [],
      Accounts: [
        {
          ID: 'acct-1',
          ChannelTypeID: 'ch-1',
          DisplayName: 'Alice Mail',
          AddressOrHandle: 'alice@acme.org',
          Scope: 'Personal',
          HealthStatus: 'Healthy',
          IsActive: true,
          CanSend: true,
        },
      ],
      Rules: [],
      Governance: {
        EffectivePolicy: {
          AllowAITriage: true,
          AllowAgentDrafting: true,
          AllowAutoSend: false,
          AllowAutoDisposition: false,
          AllowSmartModelOverride: false,
          ExternalSendRequiresApproval: true,
          UndoDelaySeconds: 10,
          BusyChatCollapseThreshold: 5,
          ReadDwellMs: 1500,
          InternalDomains: [],
          MaxBatchTriagePerClick: 10,
        },
        LockedByTier: {},
        Tiers: [],
      },
      PromotionSinks: [],
      PromotionTargets: [],
      RecipientCandidates: [],
      TriagePromptOptions: [],
      DraftPromptOptions: [],
      UserViews: [stdInboxView],
      SlotContributions: [],
    };

    const ws = new MJInboxWorkspaceController({
      Data: data,
      Callbacks: {
        OnSaveUserView: saveSpy,
        OnSelectUserView: selectSpy,
      },
    });
    ws.Mount(host);

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-views-more-toggle"]')!.click();
    const advBtn = host.querySelector('[data-testid="inbox-views-advanced-btn"]') as HTMLButtonElement;
    expect(advBtn).not.toBeNull();
    advBtn.click();

    const modal = host.querySelector('[data-testid="inbox-views-advanced-modal"]');
    expect(modal).not.toBeNull();
    expect(modal?.getAttribute('data-open')).toBe('true');

    const nameInput = host.querySelector('[data-testid="inbox-custom-view-name"]') as HTMLInputElement;
    nameInput.value = 'Urgent Board Replies';
    nameInput.dispatchEvent(new Event('input'));

    const saveBtn = host.querySelector('[data-testid="inbox-custom-view-save"]') as HTMLButtonElement;
    saveBtn.click();

    await vi.waitFor(() => {
      expect(selectSpy).toHaveBeenCalledWith(savedCustomView);
    });
    expect(saveSpy).toHaveBeenCalledTimes(1);
    // Custom view appears right in the calm native left rail!
    expect(host.querySelector('[data-testid="inbox-custom-view-view-custom-1"]')?.textContent).toContain('Urgent Board Replies');

    ws.Destroy();
    host.remove();
  });

  it('R1-H10 & R1-H20: preserves server-evaluated custom MJ: User Views order/archived items and immediately clears FrontDoorContext + inline preview on revocation', async () => {
    const { SelectVisibleThreads, CreateInitialStreamState } = await import('../../engines/stream-state.engine.js');
    const archivedUrgent = {
      ID: 'thr-arch-1',
      AccountID: 'acc-1',
      ChannelTypeID: 'ch-email',
      ChannelDisplayName: 'Email',
      Subject: 'Archived Urgent Board Renewal',
      Snippet: 'Needs review',
      SenderName: 'Elena Rostova',
      SenderAddress: 'elena@northstar.org',
      Participants: [],
      LastActivityAt: '2026-12-20T10:00:00.000Z',
      IsRead: false,
      IsStarred: false,
      NeedsReply: true,
      Status: 'Archived' as const,
      UnreadCount: 1,
      MessageCount: 1,
      HasSentMessage: false,
      IsExternalAudience: true,
      Messages: [],
      EntityLinks: [],
      RecordLinks: [],
      EntityReferences: [],
      Tags: [],
      IsHydrated: false,
    };
    const newerNormal = {
      ...archivedUrgent,
      ID: 'thr-norm-2',
      Subject: 'Newer Normal',
      Status: 'Open' as const,
      LastActivityAt: '2026-12-27T10:00:00.000Z',
    };
    const customState = CreateInitialStreamState({
      ActiveView: 'inbox',
      ActiveUserViewID: 'custom-view-1',
      ActiveUserViewIsCustom: true,
    });
    const visible = SelectVisibleThreads([archivedUrgent, newerNormal], customState);
    // Custom MJ: User View preserves archived threads AND exact server sort order (archivedUrgent first!)
    expect(visible.map((t) => t.ID)).toEqual(['thr-arch-1', 'thr-norm-2']);

    // R1-H20: InvalidatePreviewCache immediately strips cached FrontDoorContext from open thread detail
    const host = document.createElement('div');
    const inspectorHost = document.createElement('div');
    document.body.append(host, inspectorHost);
    const { MJInboxThreadDetailController } = await import('../thread-detail.controller.js');
    const resolveCalls: string[] = [];
    const ctrl = new MJInboxThreadDetailController({
      Thread: makeThread({
        ID: 'thr-norm-2',
        IsHydrated: true,
        EntityLinks: [
          {
            ID: 'lnk-1',
            ThreadID: 'thr-norm-2',
            MessageID: 'msg-1',
            EntityID: 'ent-1',
            EntityName: 'Legal: Case Notes',
            RecordID: 'note-1',
            DisplayName: 'Settlement Cap $450k',
            MatchedText: '',
            State: 'Confirmed',
            Preview: {
              EntityName: 'Legal: Case Notes',
              RecordID: 'note-1',
              DisplayName: 'Settlement Cap $450k',
              Fields: [{ Name: 'Cap', Label: 'Cap', Value: '$450k' }],
            },
          },
        ],
        FrontDoorContext: {
          ThreadID: 'thr-norm-2',
          SenderFactStrip: {
            EntityID: 'ent-1',
            EntityName: 'Legal: Case Notes',
            RecordID: 'note-1',
            DisplayName: 'Elena Rostova',
            SenderAddress: 'elena@northstar.org',
            VerificationState: 'Confirmed',
            Facts: [{ Label: 'Settlement Cap', Value: '$450k' }],
            SummaryLine: 'Elena Rostova · Settlement Cap: $450k',
          },
          SenderDisambiguation: null,
          Discrepancies: [],
          VerifiedRecords: [],
          EvaluatedAt: new Date().toISOString(),
        },
      }),
      InspectorHost: inspectorHost,
      OnResolveHovercard: async (link) => {
        resolveCalls.push(link.RecordID);
        return {
          Allowed: false,
          EntityID: link.EntityID,
          EntityName: link.EntityName,
          RecordID: link.RecordID,
          DisplayName: 'Unavailable',
          Fields: {},
          Reason: 'Access revoked',
        };
      },
    });
    ctrl.Mount(host);
    expect(host.textContent).toContain('Settlement Cap: $450k');
    expect(inspectorHost.textContent).toContain('$450k');
    ctrl.InvalidatePreviewCache();
    await vi.waitFor(() => {
      expect(host.textContent).not.toContain('Settlement Cap: $450k');
      expect(resolveCalls).toContain('note-1');
      expect(inspectorHost.textContent).not.toContain('$450k');
    });
    ctrl.Destroy();
    host.remove();
    inspectorHost.remove();
  });

  it('R2-M2 & R2-M7: renders singleton shared-role sender confirmation picker and restricts modal filter operators per field type', () => {
    // R2-M2: Singleton candidate (e.g. shared_role) renders confirmation picker
    const host = document.createElement('div');
    document.body.appendChild(host);
    const picked: string[] = [];
    const ctrl = new MJInboxThreadDetailController({
      Thread: makeThread({
        FrontDoorContext: {
          ThreadID: 'thr-single-1',
          SenderFactStrip: null,
          SenderDisambiguation: {
            MessageID: 'msg-s1',
            SenderAddress: 'support@northstar.org',
            SenderName: 'Support Team',
            Prompt: 'Confirm sender for support@northstar.org',
            Reason: 'shared_role',
            Candidates: [
              {
                EntityID: 'ent-contacts',
                EntityName: 'CRM: Contacts',
                RecordID: 'rec-support-lead',
                DisplayName: 'Maya Chen',
                Subtitle: 'Support Lead',
                MatchedEmail: 'support@northstar.org',
                Fields: {},
              },
            ],
          },
          Discrepancies: [],
          VerifiedRecords: [],
          EvaluatedAt: new Date().toISOString(),
        },
      }),
      OnConfirmSenderCandidate: async (req) => {
        picked.push(req.RecordID);
        return { Success: true, FrontDoorContext: null };
      },
    });
    ctrl.Mount(host);
    expect(host.querySelector('[data-testid="inbox-sender-disambiguation"]')).toBeTruthy();
    const chip = host.querySelector<HTMLButtonElement>('[data-testid="inbox-disambiguate-rec-support-lead"]');
    expect(chip).toBeTruthy();
    chip!.click();
    expect(picked).toEqual(['rec-support-lead']);
    ctrl.Destroy();
    host.remove();

    // R2-M7: Advanced modal filters operators strictly per field type (Status enum -> only eq/neq; Subject string -> eq/neq/contains/startswith)
    const modalHost = document.createElement('div');
    document.body.appendChild(modalHost);
    const modal = new MJInboxUserViewsModalController({ Views: [] });
    modal.Mount(modalHost);
    modal.Open();
    modalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-add-rule"]')!.click();
    const fieldSel = modalHost.querySelector<HTMLSelectElement>('[data-testid="inbox-custom-view-rule-field-0"]')!;
    const opSel = modalHost.querySelector<HTMLSelectElement>('[data-testid="inbox-custom-view-rule-op-0"]')!;
    // Default rule is TriagePriority (enum) -> only eq/neq allowed (never gt/lt/contains!)
    expect(Array.from(opSel.options).map((o) => o.value)).toEqual(['eq', 'neq']);
    // Switch field to Subject (string) -> eq/neq/contains/startswith allowed!
    fieldSel.value = 'Subject';
    fieldSel.dispatchEvent(new Event('change'));
    const opSelAfter = modalHost.querySelector<HTMLSelectElement>('[data-testid="inbox-custom-view-rule-op-0"]')!;
    expect(Array.from(opSelAfter.options).map((o) => o.value)).toEqual(['eq', 'neq', 'contains', 'startswith']);
    modal.Destroy();
    modalHost.remove();
  });

  it('R2-H10 & R2-M5: hides stale messages on failed re-hydration and refuses saving incomplete modal filter rules', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const detail = new MJInboxThreadDetailController({
      Thread: makeThread({
        IsHydrated: false,
        HydrationError: 'Access denied after grant revocation',
        Messages: [
          {
            ID: 'msg-stale',
            ThreadID: 'thr-1',
            Direction: 'Inbound',
            SenderName: 'Maya',
            SenderAddress: 'maya@acme.org',
            Recipients: [],
            SentAt: new Date().toISOString(),
            BodyText: 'STALE_REVOKED_BODY_MUST_NOT_RENDER',
            IsDraft: false,
            IsRead: true,
          },
        ],
      }),
    });
    detail.Mount(host);
    expect(host.querySelector('[data-testid="inbox-hydration-error"]')).toBeTruthy();
    expect(host.textContent ?? '').not.toContain('STALE_REVOKED_BODY_MUST_NOT_RENDER');
    detail.Destroy();
    host.remove();

    // R2-M5: Incomplete rule row (empty value) MUST NOT be silently dropped on save
    let saveCalls = 0;
    const modalHost = document.createElement('div');
    document.body.appendChild(modalHost);
    const modal = new MJInboxUserViewsModalController({
      Views: [],
      OnSaveUserView: async () => {
        saveCalls++;
        return { Success: true };
      },
    });
    modal.Mount(modalHost);
    modal.Open();
    const nameInput = modalHost.querySelector<HTMLInputElement>('[data-testid="inbox-custom-view-name"]')!;
    nameInput.value = 'Incomplete Filter Test';
    nameInput.dispatchEvent(new Event('input'));
    modalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-add-rule"]')!.click();
    const fieldSel = modalHost.querySelector<HTMLSelectElement>('[data-testid="inbox-custom-view-rule-field-0"]')!;
    fieldSel.value = 'Subject';
    fieldSel.dispatchEvent(new Event('change'));
    const valInput = modalHost.querySelector<HTMLInputElement>('[data-testid="inbox-custom-view-rule-val-0"]');
    if (valInput) {
      valInput.value = '';
      valInput.dispatchEvent(new Event('input'));
    }
    const saveBtn = modalHost.querySelector<HTMLButtonElement>('[data-testid="inbox-custom-view-save"]')!;
    saveBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(saveCalls).toBe(0);
    expect(modalHost.textContent ?? '').toMatch(/requires a field and a value/i);
    modal.Destroy();
    modalHost.remove();
  });

  it('R2-M5: editing a legacy custom view with unstructured SQL WhereClause blocks silent overwrite until ReplaceUnstructuredFilter is explicitly checked', async () => {
    const saveCalls: Array<Record<string, unknown>> = [];
    const host = document.createElement('div');
    document.body.appendChild(host);
    const modal = new MJInboxUserViewsModalController({
      Views: [
        {
          ID: 'view-legacy-dom',
          Name: 'Legacy Starred',
          Description: null,
          IsStandard: false,
          StandardViewKey: null,
          IsCustom: true,
          IsShared: false,
          IsDefault: false,
          HasSentOnly: false,
          SmartFilterEnabled: false,
          SmartFilterPrompt: null,
          FilterStateJSON: null,
          WhereClause: 'IsStarred = 1',
          SortStateJSON: null,
          CanEdit: true,
          HasUnstructuredWhereClause: true,
        },
      ],
      ActiveUserViewID: null,
      OnSaveUserView: async (req) => {
        saveCalls.push(req as unknown as Record<string, unknown>);
        return { Success: true };
      },
    });
    modal.Mount(host);
    modal.Open();
    // Click edit on legacy view
    const editBtn = host.querySelector('[data-testid="inbox-custom-view-edit-view-legacy-dom"]') as HTMLButtonElement | null;
    expect(editBtn).not.toBeNull();
    editBtn!.click();

    // Legacy warning & checkbox must appear
    expect(host.querySelector('[data-testid="inbox-custom-view-legacy-warning"]')).not.toBeNull();
    const saveBtn = host.querySelector('[data-testid="inbox-custom-view-save"]') as HTMLButtonElement | null;
    expect(saveBtn).not.toBeNull();
    saveBtn!.click();
    await Promise.resolve();
    // Blocked without explicit opt-in!
    expect(saveCalls).toHaveLength(0);

    // Explicitly check "Replace existing legacy SQL filter" -> now passes ReplaceUnstructuredFilter: true
    const chk = host.querySelector('[data-testid="inbox-custom-view-replace-legacy-checkbox"]') as HTMLInputElement;
    chk.checked = true;
    chk.dispatchEvent(new Event('change'));
    (host.querySelector('[data-testid="inbox-custom-view-save"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(saveCalls).toHaveLength(1);
    expect(saveCalls[0]!['ReplaceUnstructuredFilter']).toBe(true);
    modal.Destroy();
    host.remove();
  });

  it('Round 7 R2-M5: preserves PascalCase FilterStateJSON rules (Filters/Field/Operator/Value) on modal rename with Smart Filter', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const saveCalls: Array<Record<string, unknown>> = [];
    const modal = new MJInboxUserViewsModalController({
      Views: [
        {
          ID: 'view-pascal-r7',
          Name: 'Starred Urgent',
          Description: 'PascalCase filter state + Smart filter',
          IsStandard: false,
          StandardViewKey: null,
          IsCustom: true,
          IsShared: false,
          IsDefault: false,
          HasSentOnly: false,
          CanEdit: true,
          SmartFilterEnabled: true,
          SmartFilterPrompt: 'urgent',
          FilterStateJSON: JSON.stringify({
            Logic: 'and',
            Filters: [{ Field: 'IsStarred', Operator: 'eq', Value: true }],
          }),
          SortStateJSON: JSON.stringify([{ Field: 'LastMessageAt', Direction: 'desc' }]),
          WhereClause: "((DeletionState = 'Active') AND (IsStarred = 1)) AND (TriagePriority = 'Urgent')",
          HasUnstructuredWhereClause: false,
        },
      ],
      ActiveUserViewID: null,
      OnSaveUserView: async (req) => {
        saveCalls.push(req as unknown as Record<string, unknown>);
        return { Success: true };
      },
    });
    modal.Mount(host);
    modal.Open();
    const editBtn = host.querySelector('[data-testid="inbox-custom-view-edit-view-pascal-r7"]') as HTMLButtonElement | null;
    expect(editBtn).not.toBeNull();
    editBtn!.click();
    const nameInput = host.querySelector('[data-testid="inbox-custom-view-name"]') as HTMLInputElement | null;
    expect(nameInput).not.toBeNull();
    nameInput!.value = 'Starred Urgent Renamed';
    nameInput!.dispatchEvent(new Event('input'));
    const saveBtn = host.querySelector('[data-testid="inbox-custom-view-save"]') as HTMLButtonElement | null;
    expect(saveBtn).not.toBeNull();
    saveBtn!.click();
    await Promise.resolve();
    expect(saveCalls).toHaveLength(1);
    const spec = saveCalls[0]!['FilterSpec'] as { Logic: string; Filters: Array<{ Field: string; Operator: string; Value: unknown }> };
    expect(spec.Filters).toContainEqual({ Field: 'IsStarred', Operator: 'eq', Value: true });
    modal.Destroy();
    host.remove();
  });
  it('Round 8 R2-M5 & R2-H10: preserves LastMessageAt date gt and uppercase OR on rename, fences held OnTriageThread across revocation, and honors explicit Summary: null', async () => {
    // 1) R2-M5: LastMessageAt gt + uppercase OR survive rename verbatim
    const host = document.createElement('div');
    document.body.appendChild(host);
    const saveCalls: Array<Record<string, unknown>> = [];
    const modal = new MJInboxUserViewsModalController({
      Views: [
        {
          ID: 'view-date-r8',
          Name: 'Recent After Dec 27',
          Description: null,
          IsStandard: false,
          StandardViewKey: null,
          IsCustom: true,
          IsShared: false,
          IsDefault: false,
          HasSentOnly: false,
          SmartFilterEnabled: false,
          SmartFilterPrompt: null,
          FilterStateJSON: JSON.stringify({
            Logic: 'AND',
            Filters: [{ Field: 'LastMessageAt', Operator: 'gt', Value: '2026-12-27' }],
          }),
          WhereClause: "(DeletionState = 'Active') AND (LastMessageAt > '2026-12-27')",
          SortStateJSON: null,
          OwnerUserID: 'u-1',
          CanEdit: true,
          HasUnstructuredWhereClause: false,
        },
        {
          ID: 'view-upper-or-r8',
          Name: 'Starred Or Needs Reply',
          Description: null,
          IsStandard: false,
          StandardViewKey: null,
          IsCustom: true,
          IsShared: false,
          IsDefault: false,
          HasSentOnly: false,
          SmartFilterEnabled: false,
          SmartFilterPrompt: null,
          FilterStateJSON: JSON.stringify({
            Logic: 'OR',
            Filters: [
              { Field: 'IsStarred', Operator: 'eq', Value: true },
              { Field: 'NeedsReply', Operator: 'eq', Value: true },
            ],
          }),
          WhereClause: "(DeletionState = 'Active') AND (IsStarred = 1 OR NeedsReply = 1)",
          SortStateJSON: null,
          OwnerUserID: 'u-1',
          CanEdit: true,
          HasUnstructuredWhereClause: false,
        },
      ],
      OnSaveUserView: async (req) => {
        saveCalls.push(req as unknown as Record<string, unknown>);
        return { Success: true };
      },
    });
    modal.Mount(host);
    modal.Open();

    // Rename date view
    (host.querySelector('[data-testid="inbox-custom-view-edit-view-date-r8"]') as HTMLButtonElement).click();
    const nameIn1 = host.querySelector('[data-testid="inbox-custom-view-name"]') as HTMLInputElement;
    nameIn1.value = 'Recent After Dec 27 Renamed';
    nameIn1.dispatchEvent(new Event('input'));
    (host.querySelector('[data-testid="inbox-custom-view-save"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(saveCalls).toHaveLength(1);
    expect(saveCalls[0]!['FilterSpec']).toEqual({
      Logic: 'and',
      Filters: [{ Field: 'LastMessageAt', Operator: 'gt', Value: '2026-12-27' }],
    });

    // Rename uppercase OR view
    (host.querySelector('[data-testid="inbox-custom-view-edit-view-upper-or-r8"]') as HTMLButtonElement).click();
    const nameIn2 = host.querySelector('[data-testid="inbox-custom-view-name"]') as HTMLInputElement;
    nameIn2.value = 'Starred Or Needs Reply Renamed';
    nameIn2.dispatchEvent(new Event('input'));
    (host.querySelector('[data-testid="inbox-custom-view-save"]') as HTMLButtonElement).click();
    await Promise.resolve();
    expect(saveCalls).toHaveLength(2);
    expect(saveCalls[1]!['FilterSpec']).toEqual({
      Logic: 'or',
      Filters: [
        { Field: 'IsStarred', Operator: 'eq', Value: true },
        { Field: 'NeedsReply', Operator: 'eq', Value: true },
      ],
    });
    modal.Destroy();
    host.remove();

    // 2) R2-H10: MJInboxWorkspaceController fences held OnTriageThread across InvalidatePreviewCache & clears on explicit null
    const wsHost = document.createElement('div');
    document.body.appendChild(wsHost);
    let resolveHeldTriage!: (res: { Success: boolean; ThreadID: string; Summary?: string | null; Provenance?: null }) => void;
    let triageCall = 0;
    const baseWsData: InboxWorkspaceData = {
        ChannelTypes: [],
        Accounts: [{ ID: 'acct-1', ChannelTypeID: 'ch-1', DisplayLabel: 'Alice', AddressOrHandle: 'alice@example.com', AccountScope: 'Personal', IsActive: true }],
        Threads: [
          makeThread({
            ID: 'thr-r8-triage',
            TriageSummary: 'Existing summary',
            TriageProvenance: { MatchedRuleIDs: [], MatchedRuleNames: [], Reasoning: 'Initial', RecommendedActions: [], ExecutedActions: [] },
          }),
        ],
        Rules: [],
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriageCategories: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
        Governance: {
          EffectivePolicy: {
            EnableAITriage: true,
            EnableAIDrafts: true,
            AllowAutoSend: false,
            AllowAutoDisposition: false,
            EnableServerUndoOutbox: true,
            UndoOutboxDelaySeconds: 15,
            RequireExternalRecipientConfirmation: true,
            BusyChatCollapseThreshold: 5,
            InternalDomains: [],
          },
          LockedByTier: {},
        },
        InitialThreadID: 'thr-r8-triage',
    };
    const ctrl = new MJInboxWorkspaceController({
      Data: baseWsData,
      Callbacks: {
        OnTriageThread: async (tid) => {
          triageCall++;
          if (triageCall === 1) {
            return new Promise((resolve) => { resolveHeldTriage = resolve; });
          }
          return { Success: true, ThreadID: tid, Summary: null, Provenance: null };
        },
      },
    });
    ctrl.Mount(wsHost);
    const runTriage = (ctrl as unknown as { runTriageForThread: (tid: string) => Promise<{ Success: boolean }> }).runTriageForThread.bind(ctrl);
    const heldPromise = runTriage('thr-r8-triage');
    // Revocation fires while triage 1 is in flight!
    ctrl.InvalidatePreviewCache();
    ctrl.UpdateData({
      ...baseWsData,
      Threads: [
        makeThread({
          ID: 'thr-r8-triage',
          TriageSummary: null,
          TriageProvenance: null,
        }),
      ],
    });
    resolveHeldTriage({ Success: true, ThreadID: 'thr-r8-triage', Summary: 'WITHDRAWN_STALE_SUMMARY', Provenance: null });
    const staleOut = await heldPromise;
    expect(staleOut.Success).toBe(false);
    const thrAfterStale = (ctrl as unknown as { data: { Threads: Array<{ TriageSummary?: string | null }> } }).data.Threads[0]!;
    expect(thrAfterStale.TriageSummary).toBeNull();

    // Explicit Summary: null clears an existing summary instead of keeping old summary via ??
    ctrl.UpdateData({
      ...baseWsData,
      Threads: [
        makeThread({
          ID: 'thr-r8-triage',
          TriageSummary: 'Old summary to clear',
        }),
      ],
    });
    const clearOut = await runTriage('thr-r8-triage');
    expect(clearOut.Success).toBe(true);
    const thrAfterClear = (ctrl as unknown as { data: { Threads: Array<{ TriageSummary?: string | null; TriageProvenance?: unknown }> } }).data.Threads[0]!;
    expect(thrAfterClear.TriageSummary).toBeNull();
    expect(thrAfterClear.TriageProvenance).toBeNull();

    ctrl.Destroy();
    wsHost.remove();
  });

  it('FormatDiscrepancyConflictCountLabel and FormatDiscrepancyFieldNoteLabel handle singular, plural, and boundary values', () => {
    expect(FormatDiscrepancyConflictCountLabel(1)).toBe('1 cross-system conflict');
    expect(FormatDiscrepancyConflictCountLabel(2)).toBe('2 cross-system conflicts');
    expect(FormatDiscrepancyConflictCountLabel(5)).toBe('5 cross-system conflicts');
    expect(FormatDiscrepancyConflictCountLabel(0)).toBe('0 cross-system conflicts');
    expect(FormatDiscrepancyConflictCountLabel(-3)).toBe('0 cross-system conflicts');
    expect(FormatDiscrepancyConflictCountLabel(Number.NaN)).toBe('0 cross-system conflicts');

    expect(FormatDiscrepancyFieldNoteLabel(1)).toBe('1 field note');
    expect(FormatDiscrepancyFieldNoteLabel(2)).toBe('2 field notes');
    expect(FormatDiscrepancyFieldNoteLabel(0)).toBe('0 field notes');
    expect(FormatDiscrepancyFieldNoteLabel(-1)).toBe('0 field notes');
    expect(FormatDiscrepancyFieldNoteLabel(Number.NaN)).toBe('0 field notes');
  });

  it('renders Connected Records first with collapsed field-notes disclosure in right rail, compact pill in center header, and opens/expands/focuses on click', () => {
    const host = document.createElement('div');
    const inspectorHost = document.createElement('div');
    document.body.append(host, inspectorHost);

    const makeDiscrepancies = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        FieldKey: idx === 0 ? 'title_role' : `field_${idx}`,
        Label: idx === 0 ? 'Title / Role conflict' : `Field ${idx} conflict`,
        Summary:
          idx === 0
            ? 'Title / Role conflict: Users says "Events Director" vs People says "Director of Congress Operations"'
            : `Field ${idx} conflict: Source A says "Val ${idx}A" vs Source B says "Val ${idx}B"`,
        Severity: 'Warning' as const,
        Sources: [
          {
            EntityID: 'ent-users',
            EntityName: 'Users',
            RecordID: `usr-${idx}`,
            DisplayName: 'Claire Moreau',
            FieldName: 'Title',
            Value: idx === 0 ? 'Events Director' : `Val ${idx}A`,
          },
          {
            EntityID: 'ent-people',
            EntityName: 'People',
            RecordID: `ppl-${idx}`,
            DisplayName: 'Claire Moreau',
            FieldName: 'Title',
            Value: idx === 0 ? 'Director of Congress Operations' : `Val ${idx}B`,
          },
        ],
      }));

    // Case 1: 2 discrepancies with inspector initially open -> Connected Records cards appear BEFORE collapsed disclosure
    const toggleCalls: boolean[] = [];
    const threadWithTwo = makeThread({
      FrontDoorContext: {
        ThreadID: 'thr-1',
        SenderFactStrip: {
          EntityID: 'ent-people',
          EntityName: 'People',
          RecordID: 'ppl-0',
          DisplayName: 'Claire Moreau',
          SenderAddress: 'claire@congress.org',
          VerificationState: 'Matched',
          Facts: [],
          SummaryLine: 'Claire Moreau · People',
        },
        SenderDisambiguation: null,
        Discrepancies: makeDiscrepancies(2),
        EvaluatedAt: '2026-12-28T12:00:00Z',
      },
    });

    const ctrl = new MJInboxThreadDetailController({
      Thread: threadWithTwo,
      InspectorHost: inspectorHost,
      InspectorCollapsed: false,
      OnInspectorToggle: (collapsed) => {
        toggleCalls.push(collapsed);
        ctrl.Update({ InspectorCollapsed: collapsed });
      },
    });
    ctrl.Mount(host);

    // Zero duplicate multi-line discrepancy cards in center pane
    expect(host.querySelector('[data-testid="inbox-discrepancy-badges"]')).toBeNull();
    expect(host.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(0);
    expect(host.textContent).not.toContain('Director of Congress Operations');

    // Right rail renders Connected Records list FIRST, followed by collapsed 1-line "2 field notes" disclosure
    const recordList = inspectorHost.querySelector<HTMLElement>('.mj-inbox-record-list');
    const disclosure = inspectorHost.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies-disclosure"]');
    expect(recordList).not.toBeNull();
    expect(disclosure).not.toBeNull();
    expect(Boolean(recordList!.compareDocumentPosition(disclosure!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    const railToggle = inspectorHost.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-discrepancies-toggle"]');
    const railPanelInitial = inspectorHost.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies"]');
    expect(railToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(railToggle?.textContent).toBe('2 field notes');
    expect(railPanelInitial).not.toBeNull();
    expect(railPanelInitial?.id).toBe(railToggle?.getAttribute('aria-controls'));
    expect(railPanelInitial?.hidden).toBe(true);

    // Direct disclosure activation updates in-place: preserves keyboard focus on toggle AND keeps mounted record card intact!
    const recordSlotBeforeToggle = inspectorHost.querySelector<HTMLElement>('.mj-inbox-record-card-slot');
    railToggle!.focus();
    expect(document.activeElement).toBe(railToggle);
    railToggle!.click();
    expect(railToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(railPanelInitial?.hidden).toBe(false);
    expect(railPanelInitial?.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(2);
    expect(document.activeElement).toBe(railToggle);
    expect(inspectorHost.querySelector('.mj-inbox-record-card-slot')).toBe(recordSlotBeforeToggle);
    railToggle!.click();
    expect(railToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(railPanelInitial?.hidden).toBe(true);
    expect(document.activeElement).toBe(railToggle);
    expect(inspectorHost.querySelector('.mj-inbox-record-card-slot')).toBe(recordSlotBeforeToggle);

    // Collapse the right rail, then click center header compact pill -> opens rail, auto-expands disclosure, and focuses cards
    ctrl.Update({ InspectorCollapsed: true });
    const pluralPill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-discrepancy-pill"]');
    expect(pluralPill).not.toBeNull();
    expect(pluralPill?.textContent).toBe('2 cross-system conflicts');
    expect(pluralPill?.dataset['conflictCount']).toBe('2');
    expect(pluralPill?.getAttribute('aria-label')).toContain('2 cross-system conflicts');
    expect(pluralPill?.getAttribute('aria-label')).toContain('open Connected Records');
    expect(inspectorHost.querySelector('[data-testid="inbox-rail-discrepancies-disclosure"]')).toBeNull();

    pluralPill!.click();
    expect(toggleCalls).toEqual([false]);
    const railDiscrepancies = inspectorHost.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies"]');
    expect(railDiscrepancies).not.toBeNull();
    expect(railDiscrepancies?.hidden).toBe(false);
    expect(railDiscrepancies?.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(2);
    expect(railDiscrepancies?.textContent).toContain('Director of Congress Operations');
    expect(document.activeElement).toBe(railDiscrepancies);
    expect(host.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(0);

    // Clicking pill again while rail is ALREADY open and disclosure collapsed re-expands in-place (preserving mounted record cards) and focuses without toggling inspector
    const recordSlotBeforePillExpand = inspectorHost.querySelector<HTMLElement>('.mj-inbox-record-card-slot');
    inspectorHost.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-discrepancies-toggle"]')!.click();
    expect(railDiscrepancies?.hidden).toBe(true);
    const openPill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-discrepancy-pill"]');
    expect(openPill?.getAttribute('aria-label')).toContain('inspect in Connected Records');
    openPill!.focus();
    expect(document.activeElement).toBe(openPill);
    openPill!.click();
    expect(toggleCalls).toEqual([false]);
    expect(railDiscrepancies?.hidden).toBe(false);
    expect(document.activeElement).toBe(railDiscrepancies);
    expect(inspectorHost.querySelector('.mj-inbox-record-card-slot')).toBe(recordSlotBeforePillExpand);

    // Case 2: Update to 1 discrepancy -> singular copy in both center pill and rail disclosure
    ctrl.Update({
      Thread: makeThread({
        FrontDoorContext: {
          ThreadID: 'thr-1',
          SenderFactStrip: null,
          SenderDisambiguation: null,
          Discrepancies: makeDiscrepancies(1),
          EvaluatedAt: '2026-12-28T12:01:00Z',
        },
      }),
    });
    const singularPill = host.querySelector<HTMLButtonElement>('[data-testid="inbox-discrepancy-pill"]');
    expect(singularPill?.textContent).toBe('1 cross-system conflict');
    expect(singularPill?.dataset['conflictCount']).toBe('1');
    expect(inspectorHost.querySelector('[data-testid="inbox-rail-discrepancies-toggle"]')?.textContent).toBe('1 field note');
    expect(host.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(0);
    expect(inspectorHost.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(1);

    // Switching to another thread resets disclosure back to collapsed by default
    ctrl.Update({
      Thread: makeThread({
        ID: 'thr-2',
        FrontDoorContext: {
          ThreadID: 'thr-2',
          SenderFactStrip: null,
          SenderDisambiguation: null,
          Discrepancies: makeDiscrepancies(1),
          EvaluatedAt: '2026-12-28T12:02:00Z',
        },
      }),
    });
    expect(inspectorHost.querySelector('[data-testid="inbox-rail-discrepancies-toggle"]')?.getAttribute('aria-expanded')).toBe('false');
    expect(inspectorHost.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies"]')?.hidden).toBe(true);

    // Case 3: Update to 0 discrepancies -> 0px (neither pill nor rail disclosure)
    ctrl.Update({
      Thread: makeThread({
        ID: 'thr-2',
        FrontDoorContext: {
          ThreadID: 'thr-2',
          SenderFactStrip: null,
          SenderDisambiguation: null,
          Discrepancies: [],
          EvaluatedAt: '2026-12-28T12:03:00Z',
        },
      }),
    });
    expect(host.querySelector('[data-testid="inbox-discrepancy-pill"]')).toBeNull();
    expect(inspectorHost.querySelector('[data-testid="inbox-rail-discrepancies-disclosure"]')).toBeNull();

    ctrl.Destroy();
    host.remove();
    inspectorHost.remove();
  });

  it('handles async standalone expansion scroll order (M1) and invalidates stale pending focus on focus move or thread switch (M2)', () => {
    const readerScroll = document.createElement('div');
    readerScroll.className = 'mj-inbox-reader-scroll';
    const host = document.createElement('div');
    readerScroll.appendChild(host);
    const externalInput = document.createElement('input');
    document.body.append(readerScroll, externalInput);

    const makeConflictThread = (id: string) =>
      makeThread({
        ID: id,
        FrontDoorContext: {
          ThreadID: id,
          SenderFactStrip: null,
          SenderDisambiguation: null,
          Discrepancies: [
            {
              FieldKey: 'title_role',
              Label: 'Title / Role conflict',
              Summary: 'Title / Role conflict: Users says "A" vs People says "B"',
              Severity: 'Warning',
              Sources: [
                { EntityID: 'e-u', EntityName: 'Users', RecordID: 'u-1', DisplayName: 'Claire', FieldName: 'Title', Value: 'A' },
                { EntityID: 'e-p', EntityName: 'People', RecordID: 'p-1', DisplayName: 'Claire', FieldName: 'Title', Value: 'B' },
              ],
            },
          ],
          EvaluatedAt: '2026-12-28T12:00:00Z',
        },
      });

    // M1: Asynchronous standalone expansion without InspectorHost keeps scroll position set by scrollIntoView
    let deferExpand: (() => void) | null = null;
    const ctrl = new MJInboxThreadDetailController({
      Thread: makeConflictThread('thr-async-1'),
      InspectorCollapsed: true,
      OnInspectorToggle: (collapsed) => {
        deferExpand = () => ctrl.Update({ InspectorCollapsed: collapsed });
      },
    });
    ctrl.Mount(host);
    readerScroll.scrollTop = 40;

    let scrollIntoViewCalls = 0;
    const origScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element): void {
      scrollIntoViewCalls++;
      readerScroll.scrollTop = 640;
    };

    try {
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-discrepancy-pill"]')!.click();
      expect(deferExpand).not.toBeNull();
      deferExpand!();
      const railDiscrepancies = host.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies"]');
      expect(railDiscrepancies).not.toBeNull();
      expect(scrollIntoViewCalls).toBe(1);
      expect(readerScroll.scrollTop).toBe(640);
      expect(document.activeElement).toBe(railDiscrepancies);

      // M2a: If host defers expansion and user moves focus elsewhere, later expansion must NOT steal focus
      ctrl.Update({ InspectorCollapsed: true });
      deferExpand = null;
      host.querySelector<HTMLButtonElement>('[data-testid="inbox-discrepancy-pill"]')!.click();
      externalInput.focus();
      expect(document.activeElement).toBe(externalInput);
      deferExpand!();
      expect(document.activeElement).toBe(externalInput);

      // M2b: If OnInspectorToggle synchronously moves focus to another input while deferring expansion,
      // later expansion must NOT steal focus from that input!
      let deferExpandWithSyncFocus: (() => void) | null = null;
      const ctrlSyncFocus = new MJInboxThreadDetailController({
        Thread: makeConflictThread('thr-sync-focus'),
        InspectorCollapsed: true,
        OnInspectorToggle: (collapsed) => {
          externalInput.focus();
          deferExpandWithSyncFocus = () => ctrlSyncFocus.Update({ InspectorCollapsed: collapsed });
        },
      });
      const hostSyncFocus = document.createElement('div');
      document.body.appendChild(hostSyncFocus);
      ctrlSyncFocus.Mount(hostSyncFocus);
      const syncFocusPill = hostSyncFocus.querySelector<HTMLButtonElement>('[data-testid="inbox-discrepancy-pill"]')!;
      syncFocusPill.focus();
      expect(document.activeElement).toBe(syncFocusPill);
      syncFocusPill.click();
      expect(document.activeElement).toBe(externalInput);
      deferExpandWithSyncFocus!();
      expect(document.activeElement).toBe(externalInput);
      ctrlSyncFocus.Destroy();
      hostSyncFocus.remove();

      // M2c: If sync OnInspectorToggle switches to a different thread, original click must NOT focus new thread's discrepancies
      const ctrl2 = new MJInboxThreadDetailController({
        Thread: makeConflictThread('thr-origin'),
        InspectorCollapsed: true,
        OnInspectorToggle: () => {
          ctrl2.Update({ Thread: makeConflictThread('thr-other'), InspectorCollapsed: false });
        },
      });
      const host2 = document.createElement('div');
      document.body.appendChild(host2);
      ctrl2.Mount(host2);
      externalInput.focus();
      host2.querySelector<HTMLButtonElement>('[data-testid="inbox-discrepancy-pill"]')!.click();
      expect(host2.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies"]')?.hidden).toBe(true);
      expect(document.activeElement).toBe(externalInput);
      ctrl2.Destroy();
      host2.remove();
    } finally {
      Element.prototype.scrollIntoView = origScrollIntoView;
      ctrl.Destroy();
      readerScroll.remove();
      externalInput.remove();
    }
  });

  it('MJInboxWorkspaceController: clicking center discrepancy pill opens collapsed right rail, expands & focuses discrepancies, and keeps center pane free of duplicate cards', () => {
    const wsHost = document.createElement('div');
    document.body.appendChild(wsHost);

    const layoutEvents: Array<{ InspectorCollapsed: boolean }> = [];
    const wsData: InboxWorkspaceData = {
      Accounts: [
        {
          ID: 'acct-1',
          ChannelTypeID: 'ch-1',
          ChannelTypeName: 'Outlook',
          DriverClass: 'OutlookGraph',
          Category: 'FirstParty',
          DisplayLabel: 'Alice Mail',
          AddressOrHandle: 'alice@acme.org',
          AccountScope: 'Personal',
          HealthStatus: 'Healthy',
          IsActive: true,
        },
      ],
      ChannelTypes: [],
      Threads: [
        makeThread({
          ID: 'thr-conflict-ws',
          FrontDoorContext: {
            ThreadID: 'thr-conflict-ws',
            SenderFactStrip: null,
            SenderDisambiguation: null,
            Discrepancies: [
              {
                FieldKey: 'title_role',
                Label: 'Title / Role conflict',
                Summary: 'Title / Role conflict: Users says "Events Director" vs People says "Director of Congress Operations"',
                Severity: 'Warning',
                Sources: [
                  { EntityID: 'e-u', EntityName: 'Users', RecordID: 'u-1', DisplayName: 'Claire', FieldName: 'Title', Value: 'Events Director' },
                  { EntityID: 'e-p', EntityName: 'People', RecordID: 'p-1', DisplayName: 'Claire', FieldName: 'Title', Value: 'Director of Congress Operations' },
                ],
              },
              {
                FieldKey: 'status',
                Label: 'Status conflict',
                Summary: 'Status conflict: CRM says "Active" vs Billing says "Paused"',
                Severity: 'Warning',
                Sources: [
                  { EntityID: 'e-c', EntityName: 'CRM', RecordID: 'c-1', DisplayName: 'Claire', FieldName: 'Status', Value: 'Active' },
                  { EntityID: 'e-b', EntityName: 'Billing', RecordID: 'b-1', DisplayName: 'Claire', FieldName: 'Status', Value: 'Paused' },
                ],
              },
            ],
            EvaluatedAt: '2026-12-28T12:00:00Z',
          },
        }),
      ],
      Rules: [],
      PromotionSinks: [],
      PromotionTargets: [],
      RecipientCandidates: [],
      TriagePromptOptions: [],
      DraftPromptOptions: [],
      SlotContributions: [],
      Governance: {
        EffectivePolicy: CreateFailClosedGovernancePolicy(),
        LockedByTier: {},
        AppliedPolicyIDs: [],
      },
      InitialThreadID: 'thr-conflict-ws',
    };

    const ctrl = new MJInboxWorkspaceController({
      Data: wsData,
      LayoutPrefs: { InspectorCollapsed: true },
      Callbacks: {
        OnLayoutChange: (prefs) => layoutEvents.push({ InspectorCollapsed: prefs.InspectorCollapsed }),
      },
    });
    ctrl.Mount(wsHost);

    const initialCenterPane = wsHost.querySelector<HTMLElement>('[data-testid="inbox-thread-detail"]');
    const inspectorPane = wsHost.querySelector<HTMLElement>('[data-testid="inbox-inspector"]');
    expect(initialCenterPane).not.toBeNull();
    expect(inspectorPane).not.toBeNull();
    expect(inspectorPane?.hidden).toBe(true);
    expect(initialCenterPane?.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(0);

    const pill = initialCenterPane?.querySelector<HTMLButtonElement>('[data-testid="inbox-discrepancy-pill"]');
    expect(pill?.textContent).toBe('2 cross-system conflicts');

    pill!.click();

    expect(inspectorPane?.hidden).toBe(false);
    expect(layoutEvents).toEqual([{ InspectorCollapsed: false }]);
    const railDiscrepancies = inspectorPane?.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies"]');
    expect(railDiscrepancies).not.toBeNull();
    expect(railDiscrepancies?.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(2);
    expect(document.activeElement).toBe(railDiscrepancies);
    const liveCenterPane = wsHost.querySelector<HTMLElement>('[data-testid="inbox-thread-detail"]');
    expect(liveCenterPane).not.toBeNull();
    expect(liveCenterPane?.querySelectorAll('.mj-inbox-discrepancy-badge')).toHaveLength(0);

    ctrl.Destroy();
    wsHost.remove();
  });
});
