import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { NgZone } from '@angular/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationService } from './notification.service';

interface MockBroadcastEvent {
  data: object;
}

class MockBroadcastChannel {
  public static Channels: MockBroadcastChannel[] = [];
  public onmessage: ((event: MockBroadcastEvent) => void) | null = null;
  public Closed = false;

  constructor(public readonly name: string) {
    MockBroadcastChannel.Channels.push(this);
  }

  public postMessage(data: object): void {
    for (const peer of MockBroadcastChannel.Channels) {
      if (peer !== this && peer.name === this.name && !peer.Closed && peer.onmessage) {
        peer.onmessage({ data });
      }
    }
  }

  public close(): void {
    this.Closed = true;
  }
}

function createFakeNgZone(): NgZone {
  return {
    runOutsideAngular: <T>(fn: () => T) => fn(),
    run: <T>(fn: () => T) => fn(),
  } as Partial<NgZone> as NgZone;
}

describe('NotificationService (zero localStorage + UserInfoEngine + BroadcastChannel)', () => {
  beforeEach(() => {
    MockBroadcastChannel.Channels = [];
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('contains zero localStorage or sessionStorage references in source', () => {
    const source = readFileSync(resolve(__dirname, 'notification.service.ts'), 'utf8');
    expect(source).not.toMatch(/\blocalStorage\b/);
    expect(source).not.toMatch(/\bsessionStorage\b/);
  });

  it('restores state from UserInfoEngine and persists updates without touching browser storage', () => {
    const savedPayload = JSON.stringify({
      conversations: {
        'conv-1': {
          conversationId: 'conv-1',
          unreadMessageCount: 3,
          lastReadMessageTimestamp: null,
          lastMessageTimestamp: '2026-12-01T10:00:00.000Z',
          hasNewArtifacts: true,
          hasActiveAgentProcesses: false,
          newArtifactCount: 1,
          activeAgentProcessCount: 0,
          lastNotificationTimestamp: '2026-12-01T10:00:00.000Z',
          highestPriority: 'high',
        },
      },
      preferences: {
        enableSound: false,
        mutedConversations: ['conv-muted'],
      },
      lastUpdated: '2026-12-01T10:00:00.000Z',
    });

    const getSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(savedPayload);
    const setDebouncedSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);

    const service = new NotificationService(createFakeNgZone());

    expect(getSettingSpy).toHaveBeenCalledWith('mj.conversations.notifications.v1');
    expect(service.GetConversationNotification('conv-1')?.unreadMessageCount).toBe(3);
    expect(service.IsConversationMuted('conv-muted')).toBe(true);

    service.TrackNewMessages('conv-2', 2, new Date());
    expect(setDebouncedSpy).toHaveBeenCalledWith(
      'mj.conversations.notifications.v1',
      expect.stringContaining('"conv-2"')
    );

    service.MuteConversation('conv-2');
    expect(service.IsConversationMuted('conv-2')).toBe(true);
    service.UnmuteConversation('conv-2');
    expect(service.IsConversationMuted('conv-2')).toBe(false);

    service.MarkConversationAsRead('conv-1');
    expect(service.GetConversationNotification('conv-1')?.unreadMessageCount).toBe(0);

    service.ngOnDestroy();
  });

  it('syncs notification state across tabs via BroadcastChannel and closes on destroy', () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);

    const tab1 = new NotificationService(createFakeNgZone());
    const tab2 = new NotificationService(createFakeNgZone());

    expect(MockBroadcastChannel.Channels).toHaveLength(2);
    expect(MockBroadcastChannel.Channels[0].name).toBe('mj-conversation-notifications');

    tab1.TrackNewMessages('conv-sync', 4, new Date());
    expect(tab2.GetConversationNotification('conv-sync')?.unreadMessageCount).toBe(4);

    tab1.ngOnDestroy();
    tab2.ngOnDestroy();
    expect(MockBroadcastChannel.Channels[0].Closed).toBe(true);
    expect(MockBroadcastChannel.Channels[1].Closed).toBe(true);
  });

  it('degrades gracefully when BroadcastChannel is undefined (SSR) and when UserInfoEngine throws', () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation(() => {
      throw new Error('UserInfoEngine not initialized');
    });
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => {
      throw new Error('UserInfoEngine not initialized');
    });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const service = new NotificationService(createFakeNgZone());
    expect(() => service.TrackNewMessages('conv-ssr', 1, new Date())).not.toThrow();
    expect(service.GetConversationNotification('conv-ssr')?.unreadMessageCount).toBe(1);
    service.ngOnDestroy();
    expect(errSpy).toHaveBeenCalled();
  });
});
