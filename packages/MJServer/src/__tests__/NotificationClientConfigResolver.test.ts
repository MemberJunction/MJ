import 'reflect-metadata';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { NotificationEngine, NotificationPresenceTracker } from '@memberjunction/notifications';
import type { AppContext } from '../types.js';
import { NotificationClientConfigResolver } from '../resolvers/NotificationClientConfigResolver.js';

function makeAuthedContext(userId: string): AppContext {
  return {
    userPayload: {
      userRecord: { ID: userId, Name: 'Alice', Email: 'alice@example.com' },
    },
  } as unknown as AppContext;
}

describe('NotificationClientConfigResolver', () => {
  let resolver: NotificationClientConfigResolver;

  beforeEach(() => {
    resolver = new NotificationClientConfigResolver();
    NotificationEngine.WebPushCredentials = undefined;
    NotificationEngine.MinPrivacyMode = undefined;
    delete process.env.VAPID_SUBJECT;
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.NOTIFICATION_MIN_PRIVACY_MODE;
    NotificationPresenceTracker.Instance.ClearAll();
  });

  afterEach(() => {
    NotificationEngine.WebPushCredentials = undefined;
    NotificationEngine.MinPrivacyMode = undefined;
    NotificationPresenceTracker.Instance.ClearAll();
  });

  describe('GetNotificationClientConfig', () => {
    it('throws when unauthenticated', async () => {
      await expect(resolver.GetNotificationClientConfig({} as AppContext)).rejects.toThrow(/not authenticated/i);
    });

    it('returns WebPushEnabled=false when VAPID keys are incomplete and never exposes privateKey', async () => {
      NotificationEngine.WebPushCredentials = {
        subject: 'mailto:alerts@example.com',
        publicKey: 'PUB_ONLY',
      };
      const result = await resolver.GetNotificationClientConfig(makeAuthedContext('user-1'));
      expect(result).toEqual({
        WebPushEnabled: false,
        VapidPublicKey: null,
        MinPrivacyMode: 'Full',
      });
      expect(JSON.stringify(result)).not.toContain('privateKey');
    });

    it('returns WebPushEnabled=true, VapidPublicKey, and org MinPrivacyMode when configured', async () => {
      NotificationEngine.WebPushCredentials = {
        subject: 'mailto:alerts@example.com',
        publicKey: 'BPubKeyExample123',
        privateKey: 'SECRET_PRIVATE_KEY_NEVER_LEAKED',
      };
      NotificationEngine.MinPrivacyMode = 'TitleOnly';

      const result = await resolver.GetNotificationClientConfig(makeAuthedContext('user-1'));
      expect(result).toEqual({
        WebPushEnabled: true,
        VapidPublicKey: 'BPubKeyExample123',
        MinPrivacyMode: 'TitleOnly',
      });
      expect(JSON.stringify(result)).not.toContain('SECRET_PRIVATE_KEY_NEVER_LEAKED');
    });
  });

  describe('ReportNotificationClientPresence', () => {
    it('throws when unauthenticated', async () => {
      await expect(
        resolver.ReportNotificationClientPresence({} as AppContext, 'sess-1', 'desktop', true),
      ).rejects.toThrow(/not authenticated/i);
    });

    it('records and removes presence strictly scoped to caller UserID and rejects invalid input', async () => {
      const badKind = await resolver.ReportNotificationClientPresence(
        makeAuthedContext('user-1'),
        'sess-1',
        'smartwatch',
        true,
      );
      expect(badKind.Success).toBe(false);

      const ok = await resolver.ReportNotificationClientPresence(
        makeAuthedContext('user-1'),
        'sess-desk-1',
        'desktop',
        true,
      );
      expect(ok.Success).toBe(true);
      expect(NotificationPresenceTracker.Instance.HasConnectedClient('user-1', 'desktop')).toBe(true);
      expect(NotificationPresenceTracker.Instance.HasConnectedClient('user-2', 'desktop')).toBe(false);

      const disconnect = await resolver.ReportNotificationClientPresence(
        makeAuthedContext('user-1'),
        'sess-desk-1',
        'desktop',
        false,
        true,
      );
      expect(disconnect.Success).toBe(true);
      expect(NotificationPresenceTracker.Instance.HasConnectedClient('user-1', 'desktop')).toBe(false);
    });
  });
});
