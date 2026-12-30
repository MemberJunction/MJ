import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import type { MJInboxAccountEntity, MJInboxChannelTypeEntity } from '@memberjunction/core-entities';
import { MJ_MOCK_COMM_DIR_ENV } from '@memberjunction/communication-engine';
import {
  GmailOAuthInboxProvider,
  InboxAttachmentThumbnailCache,
  LocalJsonMultiSourceInboxProvider,
  MAX_ATTACHMENT_THUMBNAIL_BYTES,
  TeamsDelegatedChatInboxProvider,
  type InboxChannelProviderContext,
} from '../index.js';

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const SPOOFED_SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
const FAKE_MP4_BYTES = Buffer.from('000000186674797069736f6d', 'hex');
const FAKE_MP3_BYTES = Buffer.from('49443303000000000000', 'hex');

function makeUser(id: string, email: string): UserInfo {
  return new UserInfo(null, { ID: id, Name: email, Email: email, Type: 'User' });
}

function makeProviderContext(
  driverClass: string,
  user: UserInfo,
  overrides?: { AddressOrHandle?: string; SyncPolicyJSON?: string | null },
): InboxChannelProviderContext {
  const channelType = {
    ID: `ct-${driverClass.toLowerCase()}`,
    Name: driverClass,
    DriverClass: driverClass,
    IsActive: true,
  } as unknown as MJInboxChannelTypeEntity;
  const account = {
    ID: `acct-${driverClass.toLowerCase()}-${user.ID}`,
    UserID: user.ID,
    ChannelTypeID: channelType.ID,
    DisplayLabel: `${driverClass} Account`,
    AddressOrHandle: overrides?.AddressOrHandle ?? user.Email,
    AccountScope: 'Personal',
    IsActive: true,
    SyncPolicyJSON: overrides?.SyncPolicyJSON ?? null,
    UserConnectedAccountID: 'uca-teams-alice',
    CredentialBindingJSON: JSON.stringify({ BindingID: 'bind-test-1' }),
  } as unknown as MJInboxAccountEntity;

  return {
    Provider: {} as IMetadataProvider,
    Principal: { ContextUser: user, UserID: user.ID, AuthMode: 'InteractiveUser' },
    ChannelType: channelType,
    Account: account,
    InternalDomains: ['cheese-federation.org'],
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Inbox Server Media Attachment Preview Tiles & Provider Thumbnail Security', () => {
  it('TeamsDelegatedChatInboxProvider proxies hostedContents PNG even when Graph returns application/octet-stream and >512 KiB, while blocking spoofed SVG', async () => {
    const alice = makeUser('11111111-1111-4111-8111-111111111111', 'alice@cheese-federation.org');
    const ctx = makeProviderContext('TeamsDelegatedChat', alice);
    const teams = new TeamsDelegatedChatInboxProvider();

    // Create a valid 700 KiB PNG buffer (larger than the old 512 KiB limit, well below 4 MiB)
    const retinaPng = Buffer.concat([TINY_PNG_BYTES, Buffer.alloc(700 * 1024, 0x00)]);
    const origFetch = globalThis.fetch;

    const oauthModule = await import('@memberjunction/core-actions');
    vi.spyOn(
      oauthModule.DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      AccessToken: 'delegated-teams-token',
      ConnectedAccountID: 'uca-teams-alice',
      ExternalEmail: 'alice@cheese-federation.org',
    } as never);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/hostedContents/hc-retina/$value')) {
        return new Response(retinaPng, {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        });
      }
      if (url.includes('/hostedContents/hc-spoof/$value')) {
        return new Response(SPOOFED_SVG_BYTES, {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    try {
      const ok = await teams.GetAttachmentThumbnail(ctx, {
        ProviderMessageID: 'teams-19:chat-icf-msg1',
        AttachmentID: 'hosted:hc-retina',
        Attachment: {
          ID: 'hosted:hc-retina',
          FileName: 'teams-image-1.png',
          ContentType: 'application/octet-stream',
          SizeBytes: retinaPng.byteLength,
          IsInline: false,
          AttachmentKind: 'HostedImage',
        },
        MetadataJSON: JSON.stringify({ teamsChatId: '19:chat-icf', teamsMessageId: 'msg1' }),
      });

      expect(ok.Success).toBe(true);
      expect(ok.ContentType).toBe('image/png');
      expect(ok.SizeBytes).toBe(retinaPng.byteLength);
      expect(ok.SizeBytes).toBeLessThanOrEqual(MAX_ATTACHMENT_THUMBNAIL_BYTES);

      // Spoofed SVG claiming image/png MUST be rejected by magic-byte verification
      const spoofed = await teams.GetAttachmentThumbnail(ctx, {
        ProviderMessageID: 'teams-19:chat-icf-msg1',
        AttachmentID: 'hosted:hc-spoof',
        Attachment: {
          ID: 'hosted:hc-spoof',
          FileName: 'teams-image-2.png',
          ContentType: 'image/png',
          SizeBytes: SPOOFED_SVG_BYTES.byteLength,
          IsInline: false,
          AttachmentKind: 'HostedImage',
        },
        MetadataJSON: JSON.stringify({ teamsChatId: '19:chat-icf', teamsMessageId: 'msg1' }),
      });
      expect(spoofed.Success).toBe(false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('GmailOAuthInboxProvider.GetAttachmentThumbnail authenticates, returns verified raster PNG, and rejects SVG/spoofed payloads', async () => {
    const alice = makeUser('11111111-1111-4111-8111-111111111112', 'alice@cheese-federation.org');
    const ctx = makeProviderContext('Gmail', alice);
    const gmail = new GmailOAuthInboxProvider();

    const getContentSpy = vi.spyOn(gmail, 'GetAttachmentContent').mockImplementation(async (_c, input) => {
      if (input.AttachmentID === 'gmail-att-png') {
        return {
          Success: true,
          Name: 'cellar-photo.png',
          ContentType: 'application/octet-stream',
          Base64Content: TINY_PNG_BYTES.toString('base64'),
          SizeBytes: TINY_PNG_BYTES.byteLength,
        };
      }
      return {
        Success: true,
        Name: 'fake.png',
        ContentType: 'image/png',
        Base64Content: SPOOFED_SVG_BYTES.toString('base64'),
        SizeBytes: SPOOFED_SVG_BYTES.byteLength,
      };
    });

    const ok = await gmail.GetAttachmentThumbnail(ctx, {
      ProviderMessageID: 'gm-msg-1',
      AttachmentID: 'gmail-att-png',
      Attachment: { FileName: 'cellar-photo.png', ContentType: 'application/octet-stream', SizeBytes: 68 },
    });
    expect(ok.Success).toBe(true);
    expect(ok.ContentType).toBe('image/png');
    expect(ok.Base64Content).toBe(TINY_PNG_BYTES.toString('base64'));
    expect(getContentSpy).toHaveBeenCalledTimes(1);

    const svgRejected = await gmail.GetAttachmentThumbnail(ctx, {
      ProviderMessageID: 'gm-msg-1',
      AttachmentID: 'gmail-att-svg',
      Attachment: { FileName: 'logo.svg', ContentType: 'image/svg+xml', SizeBytes: 90 },
    });
    expect(svgRejected.Success).toBe(false);
    // Short-circuited before hitting Gmail API
    expect(getContentSpy).toHaveBeenCalledTimes(1);

    const spoofRejected = await gmail.GetAttachmentThumbnail(ctx, {
      ProviderMessageID: 'gm-msg-1',
      AttachmentID: 'gmail-att-spoof',
      Attachment: { FileName: 'fake.png', ContentType: 'image/png', SizeBytes: 90 },
    });
    expect(spoofRejected.Success).toBe(false);
  });

  it('LocalJsonMultiSourceInboxProvider serves image/video/audio content and magic-byte-verified raster thumbnails', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-inbox-media-local-'));
    const prevEnv = process.env[MJ_MOCK_COMM_DIR_ENV];
    process.env[MJ_MOCK_COMM_DIR_ENV] = tmpDir;

    try {
      const mailbox = 'claire@cheese-federation.org';
      const fixturePath = path.join(tmpDir, `${mailbox}.json`);
      fs.writeFileSync(
        fixturePath,
        JSON.stringify({
          Mailbox: mailbox,
          Messages: [
            {
              ID: 'local-msg-media-1',
              ThreadID: 'local-thr-media-1',
              Folder: 'Inbox',
              Direction: 'Inbound',
              From: 'marcus@cheese-federation.org',
              To: mailbox,
              ToRecipients: [mailbox],
              CCRecipients: [],
              BCCRecipients: [],
              Subject: 'ICF Media Pack',
              Body: 'Image, video, audio, and SVG attached.',
              IsRead: false,
              CreatedAt: '2026-12-29T18:00:00.000Z',
              Attachments: [
                {
                  ID: 'att-img',
                  FileName: 'wheel-rack.png',
                  ContentType: 'image/png',
                  SizeBytes: TINY_PNG_BYTES.byteLength,
                  ContentBase64: TINY_PNG_BYTES.toString('base64'),
                },
                {
                  ID: 'att-vid',
                  FileName: 'aging-clip.mp4',
                  ContentType: 'video/mp4',
                  SizeBytes: FAKE_MP4_BYTES.byteLength,
                  ContentBase64: FAKE_MP4_BYTES.toString('base64'),
                },
                {
                  ID: 'att-aud',
                  FileName: 'judge-notes.mp3',
                  ContentType: 'audio/mpeg',
                  SizeBytes: FAKE_MP3_BYTES.byteLength,
                  ContentBase64: FAKE_MP3_BYTES.toString('base64'),
                },
                {
                  ID: 'att-svg',
                  FileName: 'crest.svg',
                  ContentType: 'image/svg+xml',
                  SizeBytes: SPOOFED_SVG_BYTES.byteLength,
                  ContentBase64: SPOOFED_SVG_BYTES.toString('base64'),
                },
                {
                  ID: 'att-AUD',
                  FileName: 'voice-memo-upper.mp3',
                  ContentType: 'audio/mpeg',
                  SizeBytes: 12,
                  ContentBase64: Buffer.from('ID3-UPPER-ID', 'utf8').toString('base64'),
                },
              ],
            },
          ],
          Events: [],
          SlackChannels: [],
          SlackMessages: [],
          TeamsChats: [],
          TeamsMessages: [],
        }),
        'utf8',
      );

      const claire = makeUser('22222222-2222-4222-8222-222222222222', mailbox);
      const ctx = makeProviderContext('LocalJsonMultiSource', claire, { AddressOrHandle: mailbox });
      const driver = new LocalJsonMultiSourceInboxProvider();

      const imgThumb = await driver.GetAttachmentThumbnail(ctx, {
        ProviderMessageID: 'local-msg-media-1',
        AttachmentID: 'att-img',
      });
      expect(imgThumb.Success).toBe(true);
      expect(imgThumb.ContentType).toBe('image/png');

      const svgThumb = await driver.GetAttachmentThumbnail(ctx, {
        ProviderMessageID: 'local-msg-media-1',
        AttachmentID: 'att-svg',
      });
      expect(svgThumb.Success).toBe(false);

      const vidRes = await driver.GetAttachmentContent(ctx, {
        ProviderMessageID: 'local-msg-media-1',
        AttachmentID: 'att-vid',
      });
      expect(vidRes.Success).toBe(true);
      expect(vidRes.ContentType).toBe('video/mp4');
      expect(vidRes.Base64Content).toBe(FAKE_MP4_BYTES.toString('base64'));

      const audRes = await driver.GetAttachmentContent(ctx, {
        ProviderMessageID: 'local-msg-media-1',
        AttachmentID: 'att-aud',
      });
      expect(audRes.Success).toBe(true);
      expect(audRes.ContentType).toBe('audio/mpeg');
      expect(audRes.Base64Content).toBe(FAKE_MP3_BYTES.toString('base64'));

      // R2-M4: Case-distinct opaque attachment IDs return their own distinct bytes
      const upperAudRes = await driver.GetAttachmentContent(ctx, {
        ProviderMessageID: 'local-msg-media-1',
        AttachmentID: 'att-AUD',
      });
      expect(upperAudRes.Success).toBe(true);
      expect(upperAudRes.Base64Content).toBe(Buffer.from('ID3-UPPER-ID', 'utf8').toString('base64'));
    } finally {
      if (prevEnv === undefined) {
        delete process.env[MJ_MOCK_COMM_DIR_ENV];
      } else {
        process.env[MJ_MOCK_COMM_DIR_ENV] = prevEnv;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('InboxAttachmentThumbnailCache enforces strict per-user isolation and byte-budget LRU eviction', () => {
    const cache = new InboxAttachmentThumbnailCache(10, 60_000, 10_000, 2048);
    const aliceId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const bobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const t0 = 1_700_000_000_000;

    cache.Set(aliceId, 'm1', 'a1', { Success: true, ContentType: 'image/png', Base64Content: 'A'.repeat(1200) }, t0);
    // Bob cannot see Alice's thumbnail
    expect(cache.Get(bobId, 'm1', 'a1', t0 + 100).Hit).toBe(false);
    // Second 1200-char entry pushes total over 2048-byte budget and evicts m1/a1
    cache.Set(aliceId, 'm2', 'a2', { Success: true, ContentType: 'image/png', Base64Content: 'B'.repeat(1200) }, t0 + 200);
    expect(cache.Size).toBe(1);
    expect(cache.Get(aliceId, 'm1', 'a1', t0 + 300).Hit).toBe(false);
    expect(cache.Get(aliceId, 'm2', 'a2', t0 + 300).Hit).toBe(true);

    // L1: Individually oversized entry (> maxTotalBytes) must be rejected before insertion
    const smallBudgetCache = new InboxAttachmentThumbnailCache(10, 60_000, 10_000, 2048);
    smallBudgetCache.Set(aliceId, 'm3', 'a3', { Success: true, ContentType: 'image/png', Base64Content: 'C'.repeat(4096) }, t0);
    expect(smallBudgetCache.Size).toBe(0);
    expect(smallBudgetCache.Get(aliceId, 'm3', 'a3', t0 + 10).Hit).toBe(false);
  });
});
