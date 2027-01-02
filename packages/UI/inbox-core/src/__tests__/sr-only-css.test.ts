/**
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { InboxChannelTypeModel, InboxThreadModel } from '../index.js';
import { MJInboxThreadDetailController } from '../dom/thread-detail.controller.js';

const WIDGETS_CSS_PATH = path.resolve(__dirname, '../../styles/inbox-widgets.css');

function extractRuleBodiesForSelector(css: string, selector: string): string[] {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rulePattern = new RegExp(`(?:^|[},\\s])${escapedSelector}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'gm');
  const bodies: string[] = [];
  let match: RegExpExecArray | null = rulePattern.exec(css);
  while (match !== null) {
    if (match[1] !== undefined) {
      bodies.push(match[1]);
    }
    match = rulePattern.exec(css);
  }
  return bodies;
}

function createSampleChannelTypes(): InboxChannelTypeModel[] {
  return [
    {
      ID: 'ch-outlook',
      Name: 'OutlookGraph',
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
        SupportsArchive: true,
        SupportsDelete: true,
        SupportsTrash: true,
        SupportsSnooze: true,
        SupportsStar: true,
        ReadStateMode: 'Bidirectional',
        CachePolicy: 'EncryptedBodyCache',
        ExternalAudienceAware: true,
      },
    },
  ];
}

function createSampleThread(): InboxThreadModel {
  return {
    ID: 'thr-sr-only-1',
    AccountID: 'acct-1',
    ChannelTypeID: 'ch-outlook',
    ChannelDisplayName: 'Outlook Mail',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    Subject: 'Toolbar accessibility check',
    Snippet: 'Checking visually hidden toolbar button labels.',
    SenderName: 'Alex Rivera',
    SenderAddress: 'alex@acme.example',
    Participants: [{ Name: 'Alex Rivera', Address: 'alex@acme.example', IsExternal: false }],
    LastActivityAt: '2026-12-30T10:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: false,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [
      {
        ID: 'msg-sr-only-1',
        ThreadID: 'thr-sr-only-1',
        Direction: 'Inbound',
        SenderName: 'Alex Rivera',
        SenderAddress: 'alex@acme.example',
        Recipients: [{ Name: 'Me', Address: 'me@acme.example', IsExternal: false }],
        SentOrReceivedAt: '2026-12-30T10:00:00.000Z',
        BodyText: 'Checking visually hidden toolbar button labels.',
        IsRead: false,
        IsDraft: false,
        OutboxState: 'None',
        Attachments: [],
        EntityLinks: [],
      },
    ],
  };
}

describe('inbox-widgets.css .mj-inbox-sr-only utility', () => {
  const mountedHosts: HTMLElement[] = [];

  afterEach(() => {
    for (const host of mountedHosts.splice(0)) {
      host.remove();
    }
  });

  it('defines .mj-inbox-sr-only with standard visually-hidden CSS properties', () => {
    const css = readFileSync(WIDGETS_CSS_PATH, 'utf8');
    const ruleBodies = extractRuleBodiesForSelector(css, '.mj-inbox-sr-only');

    expect(ruleBodies.length).toBeGreaterThan(0);

    for (const body of ruleBodies) {
      expect(body).toMatch(/position\s*:\s*absolute\s*;/);
      expect(body).toMatch(/width\s*:\s*1px\s*;/);
      expect(body).toMatch(/height\s*:\s*1px\s*;/);
      expect(body).toMatch(/padding\s*:\s*0\s*;/);
      expect(body).toMatch(/margin\s*:\s*-1px\s*;/);
      expect(body).toMatch(/overflow\s*:\s*hidden\s*;/);
      expect(body).toMatch(/clip\s*:\s*rect\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)\s*;/);
      expect(body).toMatch(/clip-path\s*:\s*inset\(\s*50%\s*\)\s*;/);
      expect(body).toMatch(/white-space\s*:\s*nowrap\s*;/);
      expect(body).toMatch(/border\s*:\s*0\s*;/);
    }
  });

  it('matches the .mj-inbox-sr-only class emitted by thread detail icon-only action buttons', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    mountedHosts.push(host);

    const controller = new MJInboxThreadDetailController({
      Thread: createSampleThread(),
      ChannelTypes: createSampleChannelTypes(),
    });
    controller.Mount(host);

    const expectedTestIds = [
      'inbox-action-read',
      'inbox-action-archive',
      'inbox-action-snooze',
      'inbox-action-star',
      'inbox-action-delete',
    ];

    for (const testId of expectedTestIds) {
      const btn = host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
      expect(btn, `Expected toolbar button ${testId} to be rendered`).not.toBeNull();
      const srSpan = btn?.querySelector<HTMLSpanElement>(':scope > span.mj-inbox-sr-only');
      expect(srSpan, `Expected ${testId} to contain a .mj-inbox-sr-only span`).not.toBeNull();
      expect(srSpan?.textContent?.trim().length).toBeGreaterThan(0);
    }

    controller.Destroy();
  });
});
