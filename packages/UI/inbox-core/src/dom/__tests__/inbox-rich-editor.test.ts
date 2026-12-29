import { describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  type InboxAccountModel,
  type InboxComposeSubmission,
  type InboxEffectiveGovernanceState,
  type InboxReplySubmission,
  type InboxThreadModel,
} from '../../index.js';
import { MJInboxComposeModalController } from '../compose-modal.controller.js';
import { MJInboxComposerController } from '../composer.controller.js';
import { IsEditableDomTarget } from '../dom-helpers.js';

function createGovernance(): InboxEffectiveGovernanceState {
  return {
    EffectivePolicy: {
      ...CreateFailClosedGovernancePolicy(),
      UndoWindowSeconds: 0,
      RequireExternalSendConfirm: false,
      InternalDomains: ['cheese-federation.org'],
    },
    LockedByTier: {},
    AppliedPolicyIDs: ['policy-1'],
  };
}

function createTeamsThread(): InboxThreadModel {
  return {
    ID: 'thread-teams-1',
    AccountID: 'acct-teams',
    ChannelTypeID: 'ch-teams',
    ChannelDisplayName: 'Teams',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Subject: 'Camille Laurent',
    Snippet: 'Did you get a chance to review the Pavilion notes?',
    SenderName: 'Camille Laurent',
    SenderAddress: 'camille@cheese-federation.org',
    Participants: [
      { Name: 'Camille Laurent', Address: 'camille@cheese-federation.org', Role: 'To', IsExternal: false },
    ],
    LastActivityAt: '2026-12-27T18:00:00.000Z',
    Status: 'Open',
    IsRead: true,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [
      {
        ID: 'msg-teams-1',
        ThreadID: 'thread-teams-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SourceChannelKind: 'Teams',
        SenderName: 'Camille Laurent',
        SenderAddress: 'camille@cheese-federation.org',
        Recipients: [{ Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false }],
        Subject: 'Camille Laurent',
        BodyPlainText: 'Did you get a chance to review the Pavilion notes?',
        SentOrReceivedAt: '2026-12-27T18:00:00.000Z',
        IsExternalAudience: false,
      },
    ],
  };
}

function createAccount(): InboxAccountModel {
  return {
    ID: 'acct-outlook',
    ChannelTypeID: 'ch-outlook',
    ChannelTypeName: 'Outlook',
    DriverClass: 'OutlookGraph',
    Category: 'FirstParty',
    DisplayLabel: 'Claire Outlook',
    AddressOrHandle: 'claire@cheese-federation.org',
    AccountScope: 'Personal',
    HealthStatus: 'Healthy',
    IsActive: true,
  };
}

describe('Inbox Composer mounted with @memberjunction/html-editor-core (WYSIWYG Reply + Compose Modal)', () => {
  it('mounts MJHtmlEditorController in inline Reply composer, formats WYSIWYG bullets + bold, and sends BOTH BodyHTML and BodyPlainText', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sentPayloads: InboxReplySubmission[] = [];
    const sendSpy = vi.fn(async (payload: InboxReplySubmission) => {
      sentPayloads.push(payload);
      return {
        Success: true,
        ThreadID: 'thread-teams-1',
        MessageID: 'sent-1',
        OutboxState: 'Sent' as const,
      };
    });

    const ctrl = new MJInboxComposerController({
      Thread: createTeamsThread(),
      Governance: createGovernance(),
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnSendReply: sendSpy,
    });
    ctrl.Mount(host);

    // Real @memberjunction/html-editor-core DOM is mounted
    const editorRoot = host.querySelector<HTMLElement>('.mj-he[data-mj-ui-name="MJHtmlEditorController"]');
    const toolbar = host.querySelector<HTMLElement>('.mj-he-toolbar[role="toolbar"]');
    const surface = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    const boldBtn = host.querySelector<HTMLButtonElement>('button[data-command="bold"]')!;
    const bulletBtn = host.querySelector<HTMLButtonElement>('button[data-command="bulletList"]')!;
    const linkBtn = host.querySelector<HTMLButtonElement>('button[data-command="link"]')!;

    expect(editorRoot).not.toBeNull();
    expect(toolbar).not.toBeNull();
    expect(surface.getAttribute('contenteditable')).toBe('true');
    expect(IsEditableDomTarget(surface)).toBe(true);
    expect(boldBtn).not.toBeNull();
    expect(bulletBtn).not.toBeNull();
    expect(linkBtn).not.toBeNull();

    // Insert structured content via SetDraftBody (supports AI draft insertion + rich HTML restoration)
    ctrl.SetDraftBody(
      're: the Pavilion sponsorship, did Artisan Creamery confirm the terms?\nprospectus draft looks good overall',
      '<ul><li>re: the <b>Pavilion sponsorship</b>, did Artisan Creamery confirm the terms?</li><li>prospectus draft looks good overall</li></ul>',
    );
    const surfaceAfterSet = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    expect(surfaceAfterSet.querySelectorAll('ul > li')).toHaveLength(2);
    expect(surfaceAfterSet.querySelector('b')?.textContent).toBe('Pavilion sponsorship');

    // Trigger Cmd+Enter to send
    const sendEvt = new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true });
    surfaceAfterSet.dispatchEvent(sendEvt);
    expect(sendEvt.defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 0));

    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sentPayloads[0]?.BodyPlainText).toContain('re: the Pavilion sponsorship');
    expect(sentPayloads[0]?.BodyHTML).toContain('<ul><li>re: the <b>Pavilion sponsorship</b>');

    ctrl.Destroy();
    host.remove();
  });

  it('opens @memberjunction/html-editor-core inline link editor on Cmd+K without leaking to parent workspace search', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const parentKeydownSpy = vi.fn();
    host.addEventListener('keydown', parentKeydownSpy);

    const ctrl = new MJInboxComposerController({
      Thread: createTeamsThread(),
      Governance: createGovernance(),
      CurrentUserAddress: 'claire@cheese-federation.org',
    });
    ctrl.Mount(host);

    const surface = host.querySelector<HTMLElement>('[data-testid="inbox-composer-textarea"]')!;
    const linkEvt = new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true });
    surface.dispatchEvent(linkEvt);

    expect(linkEvt.defaultPrevented).toBe(true);
    expect(parentKeydownSpy).not.toHaveBeenCalled();
    expect(host.querySelector('.mj-he-link-editor')).not.toBeNull();

    ctrl.Destroy();
    host.remove();
  });

  it('mounts MJHtmlEditorController inside New Message Compose modal and submits BOTH BodyHTML and BodyPlainText', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sentPayloads: InboxComposeSubmission[] = [];

    const modal = new MJInboxComposeModalController({
      IsOpen: true,
      Accounts: [createAccount()],
      RecipientCandidates: [],
      Governance: createGovernance(),
      OnSendMessage: async (payload) => {
        sentPayloads.push(payload);
        return {
          Success: true,
          MessageID: 'compose-1',
          OutboxState: 'Sent',
        };
      },
    });
    modal.Mount(host);

    const editorRoot = host.querySelector<HTMLElement>('.mj-he[data-mj-ui-name="MJHtmlEditorController"]');
    const toolbar = host.querySelector<HTMLElement>('.mj-he-toolbar[role="toolbar"]');
    const surface = host.querySelector<HTMLElement>('[data-testid="inbox-compose-body"]')!;
    const boldBtn = host.querySelector<HTMLButtonElement>('button[data-command="bold"]')!;
    const bulletBtn = host.querySelector<HTMLButtonElement>('button[data-command="bulletList"]')!;

    expect(editorRoot).not.toBeNull();
    expect(toolbar).not.toBeNull();
    expect(surface.getAttribute('contenteditable')).toBe('true');
    expect(boldBtn).not.toBeNull();
    expect(bulletBtn).not.toBeNull();

    // Populate To + Subject + WYSIWYG formatted content via live user edit
    const toInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-to-input"]')!;
    toInput.value = 'camille@cheese-federation.org';
    toInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    const subjectInput = host.querySelector<HTMLInputElement>('[data-testid="inbox-compose-subject"]')!;
    subjectInput.value = 'Pavilion Review';
    subjectInput.dispatchEvent(new Event('input'));

    // Place text in editor surface, select it, and click Bold + Bullet List on the real toolbar
    surface.innerHTML = '<div>Review Pavilion schedule</div>';
    const range = document.createRange();
    range.selectNodeContents(surface.firstElementChild!);
    const sel = document.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    boldBtn.click();
    bulletBtn.click();

    const sendBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-compose-send-btn"]')!;
    expect(sendBtn.disabled).toBe(false);
    sendBtn.click();
    await new Promise((r) => setTimeout(r, 0));

    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0]?.BodyPlainText).toBe('Review Pavilion schedule');
    expect(sentPayloads[0]?.BodyHTML).toMatch(/<ul\b/i);
    expect(sentPayloads[0]?.BodyHTML).toMatch(/<(?:b|strong)\b/i);

    modal.Destroy();
    host.remove();
  });
});
