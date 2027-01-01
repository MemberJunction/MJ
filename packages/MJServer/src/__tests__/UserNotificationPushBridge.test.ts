import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseEntity, BaseEntityEvent } from '@memberjunction/core';
import { MJEventType, MJGlobal } from '@memberjunction/global';
import type { PubSubEngine } from 'type-graphql';
import { PubSubManager } from '../generic/PubSubManager.js';
import {
  PUSH_STATUS_UPDATES_TOPIC,
  StatusUpdatesFilter,
  type PushStatusNotificationPayload,
  type StatusUpdatesFilterContext,
} from '../generic/PushStatusResolver.js';
import type { UserPayload } from '../types.js';
import {
  BuildNotificationToastPreview,
  BuildUserNotificationPushPayload,
  BuildUserNotificationSyncPayload,
  CreateWebSocketDesktopOSDispatcher,
  PublishDesktopOSOnlyNotification,
  PublishUserNotificationCreated,
  PublishUserNotificationSynced,
  RegisterUserNotificationPushBridge,
  USER_NOTIFICATIONS_ENTITY_NAME,
  type UserNotificationPushBridgeHandle,
  type UserNotificationPushPayload,
  type UserNotificationPushSource,
} from '../generic/UserNotificationPushBridge.js';
import { NotificationEngine, NotificationPresenceTracker } from '@memberjunction/notifications';

function makeNotification(overrides: Partial<UserNotificationPushSource> = {}): UserNotificationPushSource {
  return {
    ID: '11111111-1111-4111-8111-111111111111',
    UserID: '22222222-2222-4222-8222-222222222222',
    Title: 'Morning Executive Brief finished',
    Message: 'Routine completed with 3 highlights.',
    Unread: true,
    NotificationTypeID: '33333333-3333-4333-8333-333333333333',
    ResourceTypeID: null,
    ResourceRecordID: null,
    ResourceConfiguration: JSON.stringify({
      type: 'UserRoutine',
      routineId: '44444444-4444-4444-8444-444444444444',
      runId: '55555555-5555-4555-8555-555555555555',
      conversationId: '66666666-6666-4666-8666-666666666666',
    }),
    ...overrides,
  };
}

function makeFakePubSub() {
  const published: Array<{ topic: string; payload: PushStatusNotificationPayload }> = [];
  const engine = {
    publish: vi.fn((topic: string, payload: PushStatusNotificationPayload) => {
      published.push({ topic, payload });
      return Promise.resolve();
    }),
  } as unknown as PubSubEngine;
  return { engine, published };
}

function raiseEntityEvent(
  entityName: string,
  type: BaseEntityEvent['type'],
  saveSubType: BaseEntityEvent['saveSubType'],
  fields: Partial<UserNotificationPushSource> = {}
): void {
  const notif = makeNotification(fields);
  const fakeEntity = Object.assign(
    { EntityInfo: { Name: entityName } },
    notif
  ) as unknown as BaseEntity;
  const beEvent = new BaseEntityEvent();
  beEvent.type = type;
  beEvent.saveSubType = saveSubType;
  beEvent.baseEntity = fakeEntity;
  MJGlobal.Instance.RaiseEvent({
    component: null,
    event: MJEventType.ComponentEvent,
    eventCode: BaseEntity.BaseEventCode,
    args: beEvent,
  });
}

describe('UserNotificationPushBridge', () => {
  let handle: UserNotificationPushBridgeHandle | null = null;

  beforeEach(() => {
    PubSubManager.Instance.SetPubSubEngine(null as unknown as PubSubEngine);
    NotificationPresenceTracker.Instance.ClearAll();
    NotificationEngine.MinPrivacyMode = undefined;
    delete process.env.NOTIFICATION_MIN_PRIVACY_MODE;
  });

  afterEach(() => {
    handle?.Dispose();
    handle = null;
    PubSubManager.Instance.SetPubSubEngine(null as unknown as PubSubEngine);
    NotificationPresenceTracker.Instance.ClearAll();
    NotificationEngine.MinPrivacyMode = undefined;
    delete process.env.NOTIFICATION_MIN_PRIVACY_MODE;
  });

  describe('BuildNotificationToastPreview', () => {
    it('returns null for null, undefined, or whitespace-only messages', () => {
      expect(BuildNotificationToastPreview(null)).toBeNull();
      expect(BuildNotificationToastPreview(undefined)).toBeNull();
      expect(BuildNotificationToastPreview('   \n\t  ')).toBeNull();
    });

    it('strips HTML tags and decodes common entities into clean single-line text', () => {
      const html = '<div><p><strong>Brief</strong> &amp; &quot;Highlights&quot;</p><p>It&#39;s ready&nbsp;now.</p></div>';
      expect(BuildNotificationToastPreview(html)).toBe('Brief & "Highlights" It\'s ready now.');
    });

    it('strips Markdown formatting and unwraps Markdown links', () => {
      const md = '## Morning Brief\n- **3 deals** moved to [Closing](https://example.com/deals)\n> Check `pipeline`';
      expect(BuildNotificationToastPreview(md)).toBe('Morning Brief 3 deals moved to Closing Check pipeline');
    });

    it('truncates long messages cleanly with an ellipsis', () => {
      const longText = 'A'.repeat(300);
      const preview = BuildNotificationToastPreview(longText, 50);
      expect(preview).toHaveLength(50);
      expect(preview?.endsWith('…')).toBe(true);
    });
  });

  describe('BuildUserNotificationPushPayload', () => {
    it('extracts conversationId, routineId, runId, and resourceConfiguration from UserRoutine notifications', () => {
      const built = BuildUserNotificationPushPayload(makeNotification());
      expect(built).not.toBeNull();
      expect(built?.OwnerUserID).toBe('22222222-2222-4222-8222-222222222222');
      expect(built?.Payload).toEqual({
        type: 'notification',
        action: 'create',
        notificationId: '11111111-1111-4111-8111-111111111111',
        title: 'Morning Executive Brief finished',
        message: 'Routine completed with 3 highlights.',
        desktopOSEnabled: false,
        desktopActive: false,
        privacyMode: 'Full',
        osTitle: 'Morning Executive Brief finished',
        osMessage: 'Routine completed with 3 highlights.',
        inboxUrl: '/app/inbox?notification=11111111-1111-4111-8111-111111111111',
        tag: 'mj-notif:11111111-1111-4111-8111-111111111111',
        notificationTypeId: '33333333-3333-4333-8333-333333333333',
        resourceConfiguration: {
          type: 'UserRoutine',
          routineId: '44444444-4444-4444-8444-444444444444',
          runId: '55555555-5555-4555-8555-555555555555',
          conversationId: '66666666-6666-4666-8666-666666666666',
        },
        conversationId: '66666666-6666-4666-8666-666666666666',
        routineId: '44444444-4444-4444-8444-444444444444',
        runId: '55555555-5555-4555-8555-555555555555',
      });
    });

    it('applies delivery hints, desktop presence flag, and org privacy floor', () => {
      NotificationEngine.MinPrivacyMode = 'TitleOnly';
      NotificationPresenceTracker.Instance.RecordActivity({
        UserID: '22222222-2222-4222-8222-222222222222',
        SessionID: 'electron-1',
        ClientKind: 'desktop',
        Focused: false,
      });

      const built = BuildUserNotificationPushPayload(makeNotification());
      expect(built?.Payload.desktopActive).toBe(true);
      expect(built?.Payload.privacyMode).toBe('TitleOnly');
      expect(built?.Payload.osTitle).toBe('Morning Executive Brief finished');
      expect(built?.Payload.osMessage).toBe('Open MemberJunction to view details.');

      const withHints = BuildUserNotificationPushPayload(makeNotification(), {
        DesktopOSEnabled: true,
        DesktopActive: false,
        EffectivePriority: 'High',
        NeedsAction: true,
        PrivacyMode: 'Generic',
        OSTitle: 'MemberJunction',
        OSMessage: 'You have a new notification',
        InboxUrl: 'https://app.example.com/app/inbox?notification=11111111-1111-4111-8111-111111111111',
      });
      expect(withHints?.Payload.desktopOSEnabled).toBe(true);
      expect(withHints?.Payload.effectivePriority).toBe('High');
      expect(withHints?.Payload.needsAction).toBe(true);
      expect(withHints?.Payload.privacyMode).toBe('Generic');
      expect(withHints?.Payload.osTitle).toBe('MemberJunction');
      expect(withHints?.Payload.osMessage).toBe('You have a new notification');
      expect(withHints?.Payload.inboxUrl).toBe('https://app.example.com/app/inbox?notification=11111111-1111-4111-8111-111111111111');
    });

    it('fails closed when UserID is missing or notification was created already read', () => {
      expect(BuildUserNotificationPushPayload(makeNotification({ UserID: '' }))).toBeNull();
      expect(BuildUserNotificationPushPayload(makeNotification({ Unread: false }))).toBeNull();
    });

    it('tolerates invalid ResourceConfiguration JSON without dropping the push', () => {
      const built = BuildUserNotificationPushPayload(makeNotification({ ResourceConfiguration: '{not-json' }));
      expect(built).not.toBeNull();
      expect(built?.Payload.resourceConfiguration).toBeUndefined();
      expect(built?.Payload.title).toBe('Morning Executive Brief finished');
    });
  });

  describe('PublishUserNotificationCreated & user isolation', () => {
    it('publishes wildcard sessionId="*" scoped strictly to ownerUserId and enforces StatusUpdatesFilter isolation', () => {
      const { engine, published } = makeFakePubSub();
      const recipientId = '22222222-2222-4222-8222-222222222222';
      const otherUserId = '99999999-9999-4999-8999-999999999999';

      const ok = PublishUserNotificationCreated(makeNotification({ UserID: recipientId }), engine);
      expect(ok).toBe(true);
      expect(published).toHaveLength(1);
      expect(published[0].topic).toBe(PUSH_STATUS_UPDATES_TOPIC);
      expect(published[0].payload.sessionId).toBe('*');
      expect(published[0].payload.ownerUserId).toBe(recipientId);

      const makeFilterContext = (id: string): StatusUpdatesFilterContext => ({
        userPayload: { userRecord: { ID: id } } as UserPayload,
      });

      // Recipient's multiple open tabs all receive the push (case-insensitive UUID check)
      expect(
        StatusUpdatesFilter({
          payload: published[0].payload,
          args: { sessionId: 'tab-session-alpha' },
          context: makeFilterContext(recipientId.toUpperCase()),
        })
      ).toBe(true);
      expect(
        StatusUpdatesFilter({
          payload: published[0].payload,
          args: { sessionId: 'tab-session-beta' },
          context: makeFilterContext(recipientId),
        })
      ).toBe(true);

      // Any other authenticated user is strictly blocked
      expect(
        StatusUpdatesFilter({
          payload: published[0].payload,
          args: { sessionId: 'tab-session-other' },
          context: makeFilterContext(otherUserId),
        })
      ).toBe(false);

      // Unauthenticated connection fails closed
      expect(
        StatusUpdatesFilter({
          payload: published[0].payload,
          args: { sessionId: 'tab-session-anon' },
          context: undefined,
        })
      ).toBe(false);
    });

    it('returns false without throwing when no PubSubEngine is configured', () => {
      expect(PublishUserNotificationCreated(makeNotification())).toBe(false);
    });
  });

  describe('RegisterUserNotificationPushBridge', () => {
    it('publishes on BaseEntity save:create for MJ: User Notifications via PubSubManager', () => {
      const { engine, published } = makeFakePubSub();
      PubSubManager.Instance.SetPubSubEngine(engine);
      handle = RegisterUserNotificationPushBridge();

      raiseEntityEvent(USER_NOTIFICATIONS_ENTITY_NAME, 'save', 'create');

      expect(published).toHaveLength(1);
      const wire = JSON.parse(published[0].payload.message ?? '{}') as UserNotificationPushPayload;
      expect(wire.type).toBe('notification');
      expect(wire.action).toBe('create');
      expect(wire.notificationId).toBe('11111111-1111-4111-8111-111111111111');
      expect(wire.conversationId).toBe('66666666-6666-4666-8666-666666666666');
    });

    it('ignores save:update, delete, and other entities', () => {
      const { engine, published } = makeFakePubSub();
      PubSubManager.Instance.SetPubSubEngine(engine);
      handle = RegisterUserNotificationPushBridge();

      raiseEntityEvent(USER_NOTIFICATIONS_ENTITY_NAME, 'save', 'update');
      raiseEntityEvent(USER_NOTIFICATIONS_ENTITY_NAME, 'delete', undefined);
      raiseEntityEvent('MJ: Users', 'save', 'create');

      expect(published).toHaveLength(0);
    });

    it('is idempotent when called multiple times and stops publishing after Dispose()', () => {
      const { engine, published } = makeFakePubSub();
      PubSubManager.Instance.SetPubSubEngine(engine);
      RegisterUserNotificationPushBridge();
      handle = RegisterUserNotificationPushBridge();

      raiseEntityEvent(USER_NOTIFICATIONS_ENTITY_NAME, 'save', 'create');
      expect(published).toHaveLength(1);

      handle.Dispose();
      raiseEntityEvent(USER_NOTIFICATIONS_ENTITY_NAME, 'save', 'create');
      expect(published).toHaveLength(1);
    });

    it('publishes cross-device read and complete sync events and cancels pending deferred mobile pushes', () => {
      const { engine, published } = makeFakePubSub();
      PubSubManager.Instance.SetPubSubEngine(engine);
      const cancelSpy = vi.spyOn(NotificationEngine.Instance, 'CancelDeferredPushForNotification');
      handle = RegisterUserNotificationPushBridge();

      raiseEntityEvent(USER_NOTIFICATIONS_ENTITY_NAME, 'save', 'update', { Unread: false });
      raiseEntityEvent(USER_NOTIFICATIONS_ENTITY_NAME, 'save', 'update', {
        Unread: false,
        ActionCompletedAt: new Date('2027-01-01T00:00:00Z'),
      });

      expect(published).toHaveLength(2);
      const readWire = JSON.parse(published[0].payload.message ?? '{}') as UserNotificationPushPayload;
      const completeWire = JSON.parse(published[1].payload.message ?? '{}') as UserNotificationPushPayload;
      expect(readWire.action).toBe('read');
      expect(readWire.tag).toBe('mj-notif:11111111-1111-4111-8111-111111111111');
      expect(completeWire.action).toBe('complete');
      expect(cancelSpy).toHaveBeenCalledTimes(2);
      cancelSpy.mockRestore();
    });

    it('dispatches desktopOS-only notifications without duplicating in-app + desktopOS sends', async () => {
      const { engine, published } = makeFakePubSub();
      const dispatcher = CreateWebSocketDesktopOSDispatcher(engine);

      // In-app + desktopOS -> skipped by dispatcher because save:create already published once
      const skipped = await dispatcher.Dispatch(
        '22222222-2222-4222-8222-222222222222',
        {
          Title: 'Already emitted',
          Message: 'Body',
          TypeName: 'Agent Completion',
          InAppNotificationID: 'notif-1',
        },
        {} as unknown as import('@memberjunction/core').UserInfo,
      );
      expect(skipped).toBe(true);
      expect(published).toHaveLength(0);

      // desktopOS-only (no InAppNotificationID) -> published once with desktopOSOnly: true
      const sent = await dispatcher.Dispatch(
        '22222222-2222-4222-8222-222222222222',
        {
          Title: 'OS Only Alert',
          Message: 'Heads up',
          TypeName: 'Agent Completion',
          PrivacyMode: 'TitleOnly',
          DesktopActive: true,
        },
        {} as unknown as import('@memberjunction/core').UserInfo,
      );
      expect(sent).toBe(true);
      expect(published).toHaveLength(1);
      const wire = JSON.parse(published[0].payload.message ?? '{}') as UserNotificationPushPayload;
      expect(wire.desktopOSEnabled).toBe(true);
      expect(wire.desktopOSOnly).toBe(true);
      expect(wire.desktopActive).toBe(true);
      expect(wire.privacyMode).toBe('TitleOnly');

      // Direct helpers work as well
      expect(BuildUserNotificationSyncPayload(makeNotification(), 'read')?.Payload.action).toBe('read');
      expect(PublishUserNotificationSynced(makeNotification(), 'complete', engine)).toBe(true);
      expect(PublishDesktopOSOnlyNotification('', { Title: 'x', Message: 'y', TypeName: 'z' }, engine)).toBe(false);
    });
  });
});
