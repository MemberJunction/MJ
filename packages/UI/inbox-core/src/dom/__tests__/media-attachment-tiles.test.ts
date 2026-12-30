// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CreateFailClosedGovernancePolicy,
  DEFAULT_MAX_INLINE_VIDEO_BYTES,
  type InboxAccountModel,
  type InboxAttachmentModel,
  type InboxChannelTypeModel,
  type InboxThreadModel,
  type InboxWorkspaceData,
} from '../../index.js';
import { InboxMediaPlaybackCoordinator } from '../../engines/media-attachment-cache.engine.js';
import { MJInboxAttachmentPreviewModalController } from '../attachment-preview-modal.controller.js';
import { BuildVerifiedMediaPlaybackUrl, BuildVerifiedRasterThumbnailUrl } from '../media-attachment-tile.js';
import { MJInboxThreadDetailController } from '../thread-detail.controller.js';
import { MJInboxWorkspaceController } from '../workspace.controller.js';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FAKE_MP4_BASE64 = btoa('ftypisom-icf-demo-video');
const FAKE_MP3_BASE64 = btoa('ID3-icf-demo-audio');
const SAFE_SVG_BASE64 = btoa('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>');

const TEAMS_CHANNEL: InboxChannelTypeModel = {
  ID: 'ch-teams',
  Name: 'TeamsDelegatedChat',
  DisplayName: 'Teams',
  DriverClass: 'TeamsDelegatedChat',
  Category: 'FirstParty',
  Icon: 'fa-solid fa-comments',
  IsActive: true,
  Capabilities: {
    Shape: 'Conversation',
    SupportsRichHtml: true,
    SupportsThreads: true,
    SupportsAttachments: true,
    ReadStateMode: 'Bidirectional',
    CachePolicy: 'EncryptedBodyCache',
    ExternalAudienceAware: true,
    SupportsReactions: true,
  },
};

const TEAMS_ACCOUNT: InboxAccountModel = {
  ID: 'acct-teams-1',
  ChannelTypeID: TEAMS_CHANNEL.ID,
  ChannelTypeName: 'Teams',
  DriverClass: 'TeamsDelegatedChat',
  DisplayLabel: 'Claire Teams',
  AddressOrHandle: 'claire@cheese-federation.org',
  Scope: 'Personal',
  HealthStatus: 'Healthy',
  IsActive: true,
  SyncLookbackDays: 30,
  MaxSyncLookbackDays: 90,
};

function makeThread(id: string, attachments: InboxAttachmentModel[]): InboxThreadModel {
  return {
    ID: id,
    AccountID: TEAMS_ACCOUNT.ID,
    ChannelTypeID: TEAMS_CHANNEL.ID,
    ChannelDisplayName: 'Teams',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    SourceChannelKind: 'Teams',
    Subject: `ICF Thread ${id}`,
    Snippet: 'Sharing media artifacts from the cave aging room.',
    SenderName: 'Marcus Chen',
    SenderAddress: 'marcus@cheese-federation.org',
    Participants: [
      { Name: 'Marcus Chen', Address: 'marcus@cheese-federation.org', Role: 'From', IsExternal: false },
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false, IsSelf: true },
    ],
    LastActivityAt: '2026-12-29T18:00:00.000Z',
    IsRead: false,
    UnreadCount: 1,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    AttachmentCount: attachments.length,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Status: 'Open',
    Tags: [],
    Messages: [
      {
        ID: `msg-${id}`,
        ThreadID: id,
        MessageKind: 'Original',
        Direction: 'Inbound',
        SourceChannelKind: 'Teams',
        SenderName: 'Marcus Chen',
        SenderAddress: 'marcus@cheese-federation.org',
        Recipients: [],
        BodyPlainText: 'Check out these attachments.',
        BodyHTML: '<p>Check out these attachments.</p>',
        SentAt: '2026-12-29T18:00:00.000Z',
        OutboxState: 'Sent',
        Attachments: attachments,
      },
    ],
    EntityLinks: [],
    IsHydrated: true,
  };
}

function makeWorkspaceData(threads: InboxThreadModel[]): InboxWorkspaceData {
  return {
    Threads: threads,
    ChannelTypes: [TEAMS_CHANNEL],
    Accounts: [TEAMS_ACCOUNT],
    Rules: [],
    Governance: {
      EffectivePolicy: CreateFailClosedGovernancePolicy(),
      LockedByTier: {},
      AppliedPolicyIDs: [],
    },
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
  };
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('L1 DOM Real Image Thumbnails + Inline Video & Audio Players', () => {
  it('lazily hydrates Teams hosted image thumbnails via IntersectionObserver, uses blob object URLs, revokes on thread switch & destroy, and blocks spoofed SVG', async () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    let urlSeq = 0;
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => {
      const url = `blob:icf-test-${++urlSeq}`;
      createdUrls.push(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
    });

    const observedElements = new Map<Element, IntersectionObserverCallback>();
    const origIO = globalThis.IntersectionObserver;
    class MockIntersectionObserver {
      private cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
      }
      observe(el: Element): void {
        observedElements.set(el, this.cb);
      }
      unobserve(el: Element): void {
        observedElements.delete(el);
      }
      disconnect(): void {
        observedElements.clear();
      }
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
      readonly root = null;
      readonly rootMargin = '200px 0px';
      readonly thresholds = [0];
    }
    globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;

    try {
      const host = document.createElement('div');
      document.body.appendChild(host);

      const thumbSpy = vi.fn(async (_msgId: string, attId: string) => {
        if (attId === 'hosted:hc-1') {
          return {
            Success: true,
            Name: 'teams-image-1.png',
            ContentType: 'image/png',
            Base64Content: TINY_PNG_BASE64,
            SizeBytes: 68,
          };
        }
        return {
          Success: true,
          Name: 'spoofed.png',
          ContentType: 'image/png',
          Base64Content: SAFE_SVG_BASE64,
          SizeBytes: 90,
        };
      });

      const t1 = makeThread('thr-1', [
        {
          ID: 'hosted:hc-1',
          FileName: 'teams-image-1.png',
          ContentType: 'application/octet-stream',
          SizeBytes: 68,
          AttachmentKind: 'HostedImage',
          SourceLabel: 'Teams',
        },
        {
          ID: 'att-spoof',
          FileName: 'spoofed.png',
          ContentType: 'image/png',
          SizeBytes: 90,
        },
        {
          ID: 'att-inline-svg',
          FileName: 'seal.svg',
          ContentType: 'image/svg+xml',
          SizeBytes: 90,
          ContentBase64: SAFE_SVG_BASE64,
        },
      ]);
      const t2 = makeThread('thr-2', []);

      const ctrl = new MJInboxWorkspaceController({
        Data: makeWorkspaceData([t1, t2]),
        CurrentUserAddress: 'claire@cheese-federation.org',
        Callbacks: {
          OnGetAttachmentThumbnail: thumbSpy,
          OnGetAttachmentContent: vi.fn(async () => ({
            Success: true,
            Name: 'teams-image-1.png',
            ContentType: 'image/png',
            Base64Content: TINY_PNG_BASE64,
            SizeBytes: 68,
          })),
        },
      });
      ctrl.Mount(host);
      await flushAsync();

      expect(thumbSpy).not.toHaveBeenCalled();

      for (const [el, cb] of [...observedElements.entries()]) {
        cb(
          [{ target: el, isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      }
      await flushAsync();

      expect(thumbSpy).toHaveBeenCalledWith('msg-thr-1', 'hosted:hc-1');
      expect(thumbSpy).toHaveBeenCalledWith('msg-thr-1', 'att-spoof');

      const teamsThumb = host.querySelector<HTMLImageElement>('[data-testid="inbox-attachment-thumb-hosted:hc-1"]');
      expect(teamsThumb).not.toBeNull();
      expect(teamsThumb?.src).toBe('blob:icf-test-1');
      expect(teamsThumb?.dataset['mediaFit']).toBe('photo');

      expect(host.querySelector('[data-testid="inbox-attachment-thumb-att-spoof"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-msg-attachment-att-spoof"] .mj-inbox-att-card-sheet')).not.toBeNull();

      const svgThumb = host.querySelector<HTMLImageElement>('[data-testid="inbox-attachment-thumb-att-inline-svg"]');
      expect(svgThumb?.src).toContain('data:image/svg+xml;base64,');
      expect(host.querySelector('[data-testid="inbox-msg-attachment-att-inline-svg"] svg')).toBeNull();

      host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-attachment-hosted:hc-1"]')?.click();
      await flushAsync();
      expect(host.querySelector('[data-testid="inbox-attachment-preview-pane"]')?.getAttribute('data-open')).toBe('true');
      expect(host.querySelector<HTMLImageElement>('[data-testid="inbox-att-preview-image"]')?.src).toContain('data:image/png;base64,');

      host.querySelector<HTMLElement>('[data-testid="inbox-thread-row-thr-2"]')?.click();
      await flushAsync();
      expect(revokedUrls).toContain('blob:icf-test-1');

      ctrl.Destroy();
      expect(createdUrls.length).toBeGreaterThan(0);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      globalThis.IntersectionObserver = origIO;
    }
  });

  it('renders inline video & audio players, cycles audio speed, coordinates single active playback, enforces video size ceiling, and expands into Preview Pane', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const contentSpy = vi.fn(async (_msgId: string, attId: string) => {
      if (attId === 'att-vid-1') {
        return {
          Success: true,
          Name: 'cave-walkthrough.mp4',
          ContentType: 'video/mp4',
          Base64Content: FAKE_MP4_BASE64,
          SizeBytes: 24_000,
        };
      }
      return {
        Success: true,
        Name: 'sommelier-brief.mp3',
        ContentType: 'audio/mpeg',
        Base64Content: FAKE_MP3_BASE64,
        SizeBytes: 18_000,
      };
    });

    const mediaThread = makeThread('thr-media', [
      {
        ID: 'att-vid-1',
        FileName: 'cave-walkthrough.mp4',
        ContentType: 'video/mp4',
        SizeBytes: 24_000,
      },
      {
        ID: 'att-aud-1',
        FileName: 'sommelier-brief.mp3',
        ContentType: 'audio/mpeg',
        SizeBytes: 18_000,
      },
      {
        ID: 'att-vid-huge',
        FileName: 'raw-4k-master.mov',
        ContentType: 'video/quicktime',
        SizeBytes: DEFAULT_MAX_INLINE_VIDEO_BYTES + 1024,
      },
    ]);

    const ctrl = new MJInboxWorkspaceController({
      Data: makeWorkspaceData([mediaThread]),
      CurrentUserAddress: 'claire@cheese-federation.org',
      Callbacks: {
        OnGetAttachmentContent: contentSpy,
      },
    });
    ctrl.Mount(host);
    await flushAsync();

    const videoEl = host.querySelector<HTMLVideoElement>('[data-testid="inbox-video-el-att-vid-1"]');
    const audioEl = host.querySelector<HTMLAudioElement>('[data-testid="inbox-audio-el-att-aud-1"]');
    expect(videoEl).not.toBeNull();
    expect(videoEl?.preload).toBe('metadata');
    expect(audioEl).not.toBeNull();
    expect(audioEl?.preload).toBe('metadata');
    expect(host.querySelector('[data-testid="inbox-video-el-att-vid-huge"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-msg-attachment-att-vid-huge"]')?.textContent).toContain('Large video');

    const speedBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-audio-speed-att-aud-1"]')!;
    expect(speedBtn.textContent).toBe('1x');
    speedBtn.click();
    expect(speedBtn.textContent).toBe('1.5x');
    expect(audioEl?.playbackRate).toBe(1.5);
    speedBtn.click();
    expect(speedBtn.textContent).toBe('2x');
    expect(audioEl?.playbackRate).toBe(2);
    speedBtn.click();
    expect(speedBtn.textContent).toBe('1x');

    const videoPauseSpy = vi.fn();
    let videoPaused = false;
    Object.defineProperty(videoEl!, 'paused', { get: () => videoPaused, configurable: true });
    videoEl!.pause = () => {
      videoPaused = true;
      videoPauseSpy();
    };
    audioEl!.play = () => {
      audioEl!.dispatchEvent(new Event('play'));
      return Promise.resolve();
    };
    videoEl!.dispatchEvent(new Event('play'));
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-audio-play-att-aud-1"]')?.click();
    expect(videoPauseSpy).toHaveBeenCalledTimes(1);

    const audioPauseSpy = vi.fn();
    let audioPaused = false;
    Object.defineProperty(audioEl!, 'paused', { get: () => audioPaused, configurable: true });
    audioEl!.pause = () => {
      audioPaused = true;
      audioPauseSpy();
    };
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-media-expand-att-aud-1"]')?.click();
    await flushAsync();
    expect(audioPauseSpy).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="inbox-att-preview-audio"]')).not.toBeNull();

    host.querySelector<HTMLButtonElement>('[data-testid="inbox-media-expand-att-vid-1"]')?.click();
    await flushAsync();
    const previewVideo = host.querySelector<HTMLVideoElement>('[data-testid="inbox-att-preview-video"]');
    expect(previewVideo).not.toBeNull();
    expect(previewVideo?.controls).toBe(true);

    ctrl.Destroy();
  });

  it('enforces pre-decode byte ceilings on inline Base64 media & thumbnails without allocating Blobs (H2)', () => {
    const oversizedBase64 = 'A'.repeat(400); // ~300 decoded bytes
    expect(BuildVerifiedMediaPlaybackUrl(oversizedBase64, 'video', 'video/mp4', 100)).toBeNull();
    expect(BuildVerifiedRasterThumbnailUrl(oversizedBase64, 'image/png', 100)).toBeNull();

    const host = document.createElement('div');
    document.body.appendChild(host);
    const thread = makeThread('thr-h2', [
      {
        ID: 'att-huge-inline',
        FileName: 'cinema-master.mp4',
        ContentType: 'video/mp4',
        SizeBytes: DEFAULT_MAX_INLINE_VIDEO_BYTES + 2048,
        ContentBase64: FAKE_MP4_BASE64,
      },
    ]);
    const ctrl = new MJInboxThreadDetailController({ Thread: thread });
    ctrl.Mount(host);

    // Must render deferred oversized card rather than decoding/rendering an inline <video>
    expect(host.querySelector('[data-testid="inbox-video-el-att-huge-inline"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-msg-attachment-att-huge-inline"]')?.textContent).toContain('Large video');
    ctrl.Destroy();
  });

  it('surgically patches hydrated sibling cards in place without interrupting active audio playback (H3)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let resolveImgThumb!: (v: { Success: boolean; ContentType: string; Base64Content: string }) => void;
    const imgThumbPromise = new Promise<{ Success: boolean; ContentType: string; Base64Content: string }>((r) => {
      resolveImgThumb = r;
    });

    const thread = makeThread('thr-h3', [
      {
        ID: 'att-aud-playing',
        FileName: 'voice-memo.mp3',
        ContentType: 'audio/mpeg',
        SizeBytes: 12_000,
        ContentBase64: FAKE_MP3_BASE64,
      },
      {
        ID: 'att-img-slow',
        FileName: 'cave-photo.png',
        ContentType: 'image/png',
        SizeBytes: 42_000,
      },
    ]);

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnGetAttachmentThumbnail: async () => imgThumbPromise,
      OnGetAttachmentContent: async () => ({ Success: true, ContentType: 'audio/mpeg', Base64Content: FAKE_MP3_BASE64 }),
    });
    ctrl.Mount(host);

    const originalAudioEl = host.querySelector<HTMLAudioElement>('[data-testid="inbox-audio-el-att-aud-playing"]');
    expect(originalAudioEl).not.toBeNull();
    let audioPaused = false;
    const pauseSpy = vi.fn(() => {
      audioPaused = true;
    });
    Object.defineProperty(originalAudioEl!, 'paused', { get: () => audioPaused, configurable: true });
    originalAudioEl!.pause = pauseSpy;
    originalAudioEl!.dispatchEvent(new Event('play'));

    // Now resolve the unrelated sibling image thumbnail
    resolveImgThumb({ Success: true, ContentType: 'image/png', Base64Content: TINY_PNG_BASE64 });
    await flushAsync();

    // Image card patched cleanly in place
    expect(host.querySelector('[data-testid="inbox-msg-attachment-att-img-slow"] img')).not.toBeNull();
    // Sibling audio element is the EXACT same DOM node and was NEVER paused!
    expect(host.querySelector('[data-testid="inbox-audio-el-att-aud-playing"]')).toBe(originalAudioEl);
    expect(pauseSpy).not.toHaveBeenCalled();

    ctrl.Destroy();
  });

  it('preserves active Preview Pane <video> DOM node when toggling IsExpandedWidth (H3)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const coord = new InboxMediaPlaybackCoordinator();
    const modal = new MJInboxAttachmentPreviewModalController({
      IsOpen: false,
      Presentation: 'pane',
      IsExpandedWidth: false,
      OnToggleExpandedWidth: () => {},
      PlaybackCoordinator: coord,
    });
    modal.Mount(host);
    modal.OpenPreview({
      MessageID: 'msg-p1',
      AttachmentID: 'att-p1',
      FileName: 'walkthrough.mp4',
      ContentType: 'video/mp4',
      SizeBytes: 24_000,
      ContentBase64: FAKE_MP4_BASE64,
    });
    await flushAsync();

    const videoBefore = host.querySelector<HTMLVideoElement>('[data-testid="inbox-att-preview-video"]');
    expect(videoBefore).not.toBeNull();

    modal.Update({ IsExpandedWidth: true });
    const videoAfter = host.querySelector<HTMLVideoElement>('[data-testid="inbox-att-preview-video"]');
    expect(videoAfter).toBe(videoBefore);
    expect(host.querySelector('[data-testid="inbox-att-preview-expand"]')?.getAttribute('aria-pressed')).toBe('true');

    modal.Destroy();
  });

  it('invalidates stale delayed autoplay when another player starts or Preview Pane opens (M1)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let resolveSlowVideo!: (v: { Success: boolean; ContentType: string; Base64Content: string }) => void;
    const slowVideoPromise = new Promise<{ Success: boolean; ContentType: string; Base64Content: string }>((r) => {
      resolveSlowVideo = r;
    });
    const coord = new InboxMediaPlaybackCoordinator();
    const thread = makeThread('thr-m1', [
      {
        ID: 'att-vid-slow',
        FileName: 'large-clip.mp4',
        ContentType: 'video/mp4',
        SizeBytes: 10 * 1024 * 1024, // > auto-hydrate threshold so click-to-load
      },
      {
        ID: 'att-aud-fast',
        FileName: 'note.mp3',
        ContentType: 'audio/mpeg',
        SizeBytes: 8_000,
        ContentBase64: FAKE_MP3_BASE64,
      },
    ]);

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      PlaybackCoordinator: coord,
      OnGetAttachmentContent: async () => slowVideoPromise,
    });
    ctrl.Mount(host);

    // Click Play on deferred video -> queues autoplay intent
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-video-load-play-att-vid-slow"]')?.click();
    await flushAsync();

    // Before slow video finishes, user starts playing the audio tile (advances coordinator epoch)
    const audioEl = host.querySelector<HTMLAudioElement>('[data-testid="inbox-audio-el-att-aud-fast"]');
    audioEl?.dispatchEvent(new Event('play'));

    // Spy on HTMLMediaElement.prototype.play to confirm stale video does NOT hijack playback
    const protoPlaySpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    try {
      resolveSlowVideo({ Success: true, ContentType: 'video/mp4', Base64Content: FAKE_MP4_BASE64 });
      await flushAsync();
      expect(host.querySelector('[data-testid="inbox-video-el-att-vid-slow"]')).not.toBeNull();
      expect(protoPlaySpy).not.toHaveBeenCalled();
    } finally {
      protoPlaySpy.mockRestore();
      ctrl.Destroy();
    }
  });

  it('drops queued IntersectionObserver notifications after thread switch or Destroy (M2)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const savedIO = globalThis.IntersectionObserver;
    const capturedCallbacks: Array<(entries: IntersectionObserverEntry[]) => void> = [];
    const observedTargets: Element[] = [];
    class DeferredIO {
      constructor(cb: (entries: IntersectionObserverEntry[]) => void) {
        capturedCallbacks.push(cb);
      }
      observe(el: Element): void {
        observedTargets.push(el);
      }
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: DeferredIO,
      configurable: true,
      writable: true,
    });

    try {
      const fetchSpy = vi.fn(async () => ({ Success: true, ContentType: 'image/png', Base64Content: TINY_PNG_BASE64 }));
      const threadA = makeThread('thr-m2-a', [
        { ID: 'att-old', FileName: 'old.png', ContentType: 'image/png', SizeBytes: 1000 },
      ]);
      const threadB = makeThread('thr-m2-b', []);

      const ctrl = new MJInboxThreadDetailController({
        Thread: threadA,
        OnGetAttachmentThumbnail: fetchSpy,
      });
      ctrl.Mount(host);
      expect(capturedCallbacks.length).toBe(1);
      const staleCb = capturedCallbacks[0]!;
      const staleTarget = observedTargets[0]!;

      // Switch to thread B before the queued IO callback fires
      ctrl.Update({ Thread: threadB });
      staleCb([{ isIntersecting: true, target: staleTarget } as unknown as IntersectionObserverEntry]);
      await flushAsync();

      expect(fetchSpy).not.toHaveBeenCalled();
      ctrl.Destroy();
    } finally {
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        value: savedIO,
        configurable: true,
        writable: true,
      });
    }
  });

  it('bounds concurrent hydrations to 4, preserves case-sensitive IDs, and requires click for unknown-size videos (M3/M4/H1)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let inFlight = 0;
    let maxInFlight = 0;
    const requestedIds: string[] = [];
    const resolvers: Array<() => void> = [];

    const attachments: InboxAttachmentModel[] = Array.from({ length: 8 }, (_, idx) => ({
      ID: idx === 0 ? 'OpaqueID_A' : idx === 1 ? 'OpaqueID_a' : `img-${idx}`,
      FileName: `photo-${idx}.png`,
      ContentType: 'image/png',
      SizeBytes: 2048,
    }));
    // Add unknown-size video that must NOT auto-hydrate until clicked
    attachments.push({
      ID: 'vid-unknown-size',
      FileName: 'unknown.mp4',
      ContentType: 'video/mp4',
      SizeBytes: 0,
    });

    const thread = makeThread('thr-m3', attachments);

    const contentSpy = vi.fn(async (_msgId: string, attId: string) => ({
      Success: true,
      ContentType: 'video/mp4',
      Base64Content: FAKE_MP4_BASE64,
      Name: attId,
    }));

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnGetAttachmentThumbnail: async (_msgId, attId) => {
        requestedIds.push(attId);
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise<void>((r) => resolvers.push(r));
        inFlight--;
        return { Success: true, ContentType: 'image/png', Base64Content: TINY_PNG_BASE64 };
      },
      OnGetAttachmentContent: contentSpy,
    });
    ctrl.Mount(host);
    await flushAsync();

    // Concurrency strictly bounded at 4
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(inFlight).toBe(4);
    // Unknown-size video did NOT auto-hydrate
    expect(contentSpy).not.toHaveBeenCalled();

    // Drain all queued thumbnail fetches
    while (resolvers.length > 0) {
      const next = resolvers.shift();
      next?.();
      await flushAsync();
    }

    // Both case-distinct opaque IDs were fetched independently (M4)
    expect(requestedIds).toContain('OpaqueID_A');
    expect(requestedIds).toContain('OpaqueID_a');
    expect(requestedIds.length).toBe(8);

    // Re-rendering does NOT re-fetch already-attempted attachments even if evicted (H1)
    ctrl.Render();
    await flushAsync();
    expect(requestedIds.length).toBe(8);

    ctrl.Destroy();
  });

  it('transitions to error UI on media decode error and preserves cloud Reference ExternalUrl fallback (M6/M7)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const thread = makeThread('thr-m67', [
      {
        ID: 'att-corrupt-audio',
        FileName: 'corrupt.mp3',
        ContentType: 'audio/mpeg',
        SizeBytes: 2048,
        ContentBase64: FAKE_MP3_BASE64,
      },
      {
        ID: 'att-sp-video',
        FileName: 'townhall.mp4',
        ContentType: 'video/mp4',
        SizeBytes: 1024,
        AttachmentKind: 'Reference',
        SourceLabel: 'SharePoint',
        ExternalUrl: 'https://contoso.sharepoint.com/sites/icf/townhall.mp4',
      },
    ]);

    const contentSpy = vi.fn(async () => ({
      Success: true,
      ExternalUrl: 'https://contoso.sharepoint.com/sites/icf/townhall.mp4',
    }));

    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnGetAttachmentContent: contentSpy,
    });
    ctrl.Mount(host);
    await flushAsync();

    // SharePoint Reference video must NOT auto-fetch and must render its working external link (M7)
    expect(contentSpy).not.toHaveBeenCalled();
    const extLink = host.querySelector<HTMLAnchorElement>('[data-testid="inbox-media-open-external-att-sp-video"]');
    expect(extLink?.href).toBe('https://contoso.sharepoint.com/sites/icf/townhall.mp4');

    // Trigger browser decode error on the audio element (M6)
    const audioEl = host.querySelector<HTMLAudioElement>('[data-testid="inbox-audio-el-att-corrupt-audio"]');
    expect(audioEl).not.toBeNull();
    audioEl!.dispatchEvent(new Event('error'));
    await flushAsync();

    // Card surgically patched to error fallback UI
    expect(host.querySelector('[data-testid="inbox-audio-el-att-corrupt-audio"]')).toBeNull();
    expect(host.querySelector('[data-testid="inbox-msg-attachment-att-corrupt-audio"]')?.textContent).toContain('could not be decoded');

    ctrl.Destroy();
  });

  it('rebuilds functional attachment controls after InvalidatePreviewCache on an ordinary thread (R2-H1)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const previewSpy = vi.fn();
    const thread = makeThread('thr-r2-h1', [
      { ID: 'att-pdf-1', FileName: 'report.pdf', ContentType: 'application/pdf', SizeBytes: 4096 },
    ]);
    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnPreviewAttachment: previewSpy,
    });
    ctrl.Mount(host);

    // InvalidatePreviewCache without FrontDoorContext/TriageProvenance must still re-render live controls
    ctrl.InvalidatePreviewCache();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-msg-attachment-att-pdf-1"]')?.click();
    expect(previewSpy).toHaveBeenCalledTimes(1);

    ctrl.Destroy();
  });

  it('preserves active audio playback across identical host updates AND delayed inline CID hydration (R2-H2)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let resolveThumb!: (v: { Success: boolean; ContentType: string; Base64Content: string }) => void;
    let resolveCid!: (v: { Success: boolean; ContentType: string; Base64Content: string }) => void;
    const thumbPromise = new Promise<{ Success: boolean; ContentType: string; Base64Content: string }>((r) => {
      resolveThumb = r;
    });
    const cidPromise = new Promise<{ Success: boolean; ContentType: string; Base64Content: string }>((r) => {
      resolveCid = r;
    });

    const thread = makeThread('thr-r2-h2', [
      {
        ID: 'att-voice-live',
        FileName: 'voice.mp3',
        ContentType: 'audio/mpeg',
        SizeBytes: 8_000,
        ContentBase64: FAKE_MP3_BASE64,
      },
      {
        ID: 'att-photo-late',
        FileName: 'cave.png',
        ContentType: 'image/png',
        SizeBytes: 12_000,
      },
      {
        ID: 'att-cid-logo',
        FileName: 'logo.png',
        ContentType: 'image/png',
        SizeBytes: 2_000,
        IsInline: true,
        ContentID: '<cid-logo-1>',
      },
    ]);
    thread.ChannelShape = 'Email';
    thread.SourceChannelKind = 'Email';
    thread.Messages[0]!.SourceChannelKind = 'Email';
    thread.Messages[0]!.BodyHTML = '<p>Hello <img src="cid:cid-logo-1" /></p>';

    let cidFetchCount = 0;
    const ctrl = new MJInboxThreadDetailController({
      Thread: thread,
      OnGetAttachmentThumbnail: async () => thumbPromise,
      OnGetAttachmentContent: async (_m, attId) => {
        if (attId === 'att-cid-logo') {
          cidFetchCount++;
          return cidPromise;
        }
        return { Success: true, ContentType: 'audio/mpeg', Base64Content: FAKE_MP3_BASE64 };
      },
    });
    ctrl.Mount(host);

    const originalAudioEl = host.querySelector<HTMLAudioElement>('[data-testid="inbox-audio-el-att-voice-live"]');
    expect(originalAudioEl).not.toBeNull();
    let audioPaused = false;
    const pauseSpy = vi.fn(() => {
      audioPaused = true;
    });
    Object.defineProperty(originalAudioEl!, 'paused', { get: () => audioPaused, configurable: true });
    originalAudioEl!.pause = pauseSpy;
    originalAudioEl!.dispatchEvent(new Event('play'));

    // 1. Sibling thumbnail hydrates -> surgical patch
    resolveThumb({ Success: true, ContentType: 'image/png', Base64Content: TINY_PNG_BASE64 });
    await flushAsync();
    expect(host.querySelector('[data-testid="inbox-audio-el-att-voice-live"]')).toBe(originalAudioEl);

    // 2. Identical host Update({ Thread }) follows -> must NOT re-render or pause
    ctrl.Update({ Thread: thread });
    expect(host.querySelector('[data-testid="inbox-audio-el-att-voice-live"]')).toBe(originalAudioEl);
    expect(pauseSpy).not.toHaveBeenCalled();

    // 3. Delayed inline CID image completes (triggers Render()) -> must STILL preserve live audio element!
    expect(cidFetchCount).toBe(1);
    resolveCid({ Success: true, ContentType: 'image/png', Base64Content: TINY_PNG_BASE64 });
    await flushAsync();
    expect(host.querySelector('[data-testid="inbox-audio-el-att-voice-live"]')).toBe(originalAudioEl);
    expect(pauseSpy).not.toHaveBeenCalled();

    ctrl.Destroy();
  });

  it('prevents delayed native play event from pausing a newer player or cancelling deferred autoplay (R2-M2)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const coord = new InboxMediaPlaybackCoordinator();
    const thread = makeThread('thr-r2-m2', [
      { ID: 'aud-1', FileName: 'one.mp3', ContentType: 'audio/mpeg', SizeBytes: 4000, ContentBase64: FAKE_MP3_BASE64 },
      { ID: 'vid-2', FileName: 'two.mp4', ContentType: 'video/mp4', SizeBytes: 6000, ContentBase64: FAKE_MP4_BASE64 },
    ]);
    const ctrl = new MJInboxThreadDetailController({ Thread: thread, PlaybackCoordinator: coord });
    ctrl.Mount(host);

    const aud1 = host.querySelector<HTMLAudioElement>('[data-testid="inbox-audio-el-aud-1"]')!;
    const vid2 = host.querySelector<HTMLVideoElement>('[data-testid="inbox-video-el-vid-2"]')!;
    let aud1Paused = true;
    let vid2Paused = true;
    const vid2PauseSpy = vi.fn(() => {
      vid2Paused = true;
    });
    Object.defineProperty(aud1, 'paused', { get: () => aud1Paused, configurable: true });
    Object.defineProperty(vid2, 'paused', { get: () => vid2Paused, configurable: true });
    aud1.play = () => {
      aud1Paused = false;
      return Promise.resolve();
    };
    aud1.pause = () => {
      aud1Paused = true;
    };
    vid2.play = () => {
      vid2Paused = false;
      return Promise.resolve();
    };
    vid2.pause = vid2PauseSpy;

    // Click Play on audio 1, then immediately click Play on video 2 before audio 1's async native 'play' fires
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-audio-play-aud-1"]')?.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-video-play-vid-2"]')?.click();
    expect(vid2Paused).toBe(false);

    // Delayed native 'play' event arrives for audio 1 -> MUST NOT pause video 2!
    aud1.dispatchEvent(new Event('play'));
    expect(vid2PauseSpy).not.toHaveBeenCalled();
    expect(vid2Paused).toBe(false);

    // R3-M2: Play A -> manually pause A -> start B -> delayed native 'play' on A MUST NOT pause B!
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-audio-play-aud-1"]')?.click();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-audio-play-aud-1"]')?.click(); // manual pause
    vid2PauseSpy.mockClear();
    host.querySelector<HTMLButtonElement>('[data-testid="inbox-video-play-vid-2"]')?.click();
    expect(vid2Paused).toBe(false);
    aud1.dispatchEvent(new Event('play'));
    expect(vid2PauseSpy).not.toHaveBeenCalled();
    expect(vid2Paused).toBe(false);

    ctrl.Destroy();
  });

  it('prevents obsolete thread requests from starving a new thread, preserves MIME on octet-stream, handles detached hosts, quotes in IDs, and attachment content updates (R2-M3/M5/M6/M7/M8/L1/L2)', async () => {
    // Detached host (not appended to document.body!) — tests R2-M8
    const detachedHost = document.createElement('div');
    const threadA = makeThread('thr-r2-starve-a', [
      { ID: 'hang-1', FileName: 'a1.png', ContentType: 'image/png', SizeBytes: 1000 },
      { ID: 'hang-2', FileName: 'a2.png', ContentType: 'image/png', SizeBytes: 1000 },
      { ID: 'hang-3', FileName: 'a3.png', ContentType: 'image/png', SizeBytes: 1000 },
      { ID: 'hang-4', FileName: 'a4.png', ContentType: 'image/png', SizeBytes: 1000 },
    ]);
    const threadB = makeThread('thr-r2-starve-b', [
      { ID: 'aud-"quoted"', FileName: 'voice.webm', ContentType: 'audio/webm', SizeBytes: 4000 },
      {
        ID: 'ref-media',
        FileName: 'clip.mp4',
        ContentType: 'video/mp4',
        SizeBytes: 5000,
        AttachmentKind: 'Reference',
        ExternalUrl: 'https://old.example.com/clip.mp4',
      },
    ]);

    const neverResolve = new Promise<{ Success: boolean }>(() => {});
    const requestedInB: string[] = [];

    const ctrl = new MJInboxThreadDetailController({
      Thread: threadA,
      OnGetAttachmentThumbnail: async () => neverResolve,
      OnGetAttachmentContent: async (_m, attId) => {
        requestedInB.push(attId);
        if (attId === 'ref-media') {
          return { Success: true, ExternalUrl: 'https://new.sharepoint.com/clip.mp4' };
        }
        // Return generic application/octet-stream for audio/webm (R2-M5)
        return { Success: true, Name: 'voice.webm', ContentType: 'application/octet-stream', Base64Content: FAKE_MP3_BASE64 };
      },
    });
    ctrl.Mount(detachedHost);
    await flushAsync();

    // Switch to thread B while all 4 requests in thread A are still hanging (R2-M3)
    ctrl.Update({ Thread: threadB });
    await flushAsync();

    // Thread B audio with quotes in ID hydrated cleanly on detached host with octet-stream fallback (R2-M3, R2-M5, R2-M8, R2-L1)
    expect(requestedInB).toContain('aud-"quoted"');
    const audioEl = detachedHost.querySelector<HTMLAudioElement>('audio');
    expect(audioEl).not.toBeNull();

    // Explicit click on Reference media returns replacement ExternalUrl which wins over old URL (R2-L2)
    detachedHost.querySelector<HTMLButtonElement>('[data-testid="inbox-video-load-play-ref-media"]')?.click();
    await flushAsync();
    const extLink = detachedHost.querySelector<HTMLAnchorElement>('[data-testid="inbox-media-open-external-ref-media"]');
    expect(extLink?.href).toBe('https://new.sharepoint.com/clip.mp4');

    // Decode error on fetcher-backed audio allows functional Retry -> re-fetches from server (R2-M6)
    const countBeforeRetry = requestedInB.length;
    audioEl!.dispatchEvent(new Event('error'));
    await flushAsync();
    const retryBtn = detachedHost.querySelector<HTMLButtonElement>('button.mj-inbox-media-retry-btn');
    expect(retryBtn?.textContent).toBe('Retry');
    retryBtn?.click();
    await flushAsync();
    expect(requestedInB.length).toBeGreaterThan(countBeforeRetry);

    // Updating embedded attachment payload with same ID invalidates stale cached Blob URL (R2-M7)
    const embeddedV1 = makeThread('thr-r2-rev', [
      { ID: 'same-id', FileName: 'v1.mp3', ContentType: 'audio/mpeg', SizeBytes: 100, ContentBase64: FAKE_MP3_BASE64 },
    ]);
    ctrl.Update({ Thread: embeddedV1 });
    const srcV1 = detachedHost.querySelector<HTMLAudioElement>('audio')?.src;
    const embeddedV2 = makeThread('thr-r2-rev', [
      { ID: 'same-id', FileName: 'v2.mp3', ContentType: 'audio/mpeg', SizeBytes: 120, ContentBase64: btoa('ID3-updated-audio-v2-bytes') },
    ]);
    ctrl.Update({ Thread: embeddedV2 });
    const srcV2 = detachedHost.querySelector<HTMLAudioElement>('audio')?.src;
    expect(srcV2).toBeTruthy();
    expect(srcV2).not.toBe(srcV1);

    ctrl.Destroy();
  });

  it('persists Preview Pane decode failure across expand/collapse toggles (R2-M6)', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const modal = new MJInboxAttachmentPreviewModalController({
      IsOpen: false,
      Presentation: 'pane',
      IsExpandedWidth: false,
      OnToggleExpandedWidth: () => {},
    });
    modal.Mount(host);
    modal.OpenPreview({
      MessageID: 'msg-err',
      AttachmentID: 'att-err',
      FileName: 'broken.mp4',
      ContentType: 'video/mp4',
      SizeBytes: 500,
      ContentBase64: FAKE_MP4_BASE64,
    });
    await flushAsync();

    const video = host.querySelector<HTMLVideoElement>('[data-testid="inbox-att-preview-video"]');
    expect(video).not.toBeNull();
    video!.dispatchEvent(new Event('error'));
    expect(host.querySelector('[data-testid="inbox-att-preview-video"]')).toBeNull();

    // Toggling expand must NOT recreate the broken player
    modal.Update({ IsExpandedWidth: true });
    expect(host.querySelector('[data-testid="inbox-att-preview-video"]')).toBeNull();

    // R3-H1: Opening a different valid attachment B MUST reset mediaDecodeFailed and render normally!
    modal.OpenPreview({
      MessageID: 'msg-ok',
      AttachmentID: 'att-ok',
      FileName: 'healthy-voice.mp3',
      ContentType: 'audio/mpeg',
      SizeBytes: 500,
      ContentBase64: FAKE_MP3_BASE64,
    });
    await flushAsync();
    expect(host.querySelector('[data-testid="inbox-att-preview-audio"]')).not.toBeNull();

    modal.OpenPreview({
      MessageID: 'msg-ok-vid',
      AttachmentID: 'att-ok-vid',
      FileName: 'healthy-demo.mp4',
      ContentType: 'video/mp4',
      SizeBytes: 500,
      ContentBase64: FAKE_MP4_BASE64,
    });
    await flushAsync();
    expect(host.querySelector('[data-testid="inbox-att-preview-video"]')).not.toBeNull();

    modal.Destroy();
  });
});
