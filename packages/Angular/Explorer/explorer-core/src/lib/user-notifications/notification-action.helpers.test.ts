import '@angular/compiler';
import { describe, it, expect, vi } from 'vitest';
import { EntityInfo, type IMetadataProvider, type TransactionGroupBase } from '@memberjunction/core';
import { MJUserNotificationEntity } from '@memberjunction/core-entities';
import type { ApplicationManager } from '@memberjunction/ng-base-application';
import type { NavigationService, SharedService } from '@memberjunction/ng-shared';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
  FormatRelativeNotificationTime,
  HandlePushNotificationToastClick,
  IsNotificationClickable,
  MarkNotificationAsRead,
  NavigateToNotificationTarget,
  NavigateToOSNotificationDeepLink,
} from './notification-action.helpers';

function makeNotification(overrides: Partial<Record<string, unknown>> = {}): MJUserNotificationEntity {
  return {
    ID: 'n-1',
    Title: 'Test notification',
    Message: 'Body',
    Unread: true,
    NotificationTypeID: null,
    NotificationType: null,
    ResourceTypeID: null,
    ResourceRecordID: null,
    ResourceConfiguration: null,
    ...overrides,
  } as unknown as MJUserNotificationEntity;
}

describe('notification-action.helpers', () => {
  it('treats handoff-offer notifications as clickable and navigates to Conversation Console', () => {
    const openNavItem = vi.fn();
    const shared = { ResourceTypeByID: vi.fn() } as unknown as SharedService;
    const notification = makeNotification({
      ResourceConfiguration: JSON.stringify({ type: 'handoff-offer', offerId: 'offer-42' }),
    });

    expect(IsNotificationClickable(notification, shared)).toBe(true);

    const handled = NavigateToNotificationTarget(notification, {
      SharedService: shared,
      NavigationService: { OpenNavItem: openNavItem } as unknown as NavigationService,
      AppManager: {
        GetAppByName: (name: string) => (name === 'Meet' ? { ID: 'meet-1', GetColor: () => '#0891b2' } : null),
        GetActiveApp: () => null,
      } as unknown as ApplicationManager,
      Provider: {} as IMetadataProvider,
    });

    expect(handled).toBe(true);
    expect(openNavItem).toHaveBeenCalledWith(
      'meet-1',
      expect.objectContaining({
        DriverClass: 'HumanHandoffConsoleResource',
        Configuration: { offer: 'offer-42' },
      }),
      '#0891b2'
    );
  });

  it('treats meeting and Meeting Invitation notifications as clickable and navigates to Meetings', () => {
    const openNavItem = vi.fn();
    const shared = { ResourceTypeByID: vi.fn() } as unknown as SharedService;

    const meetingByConfig = makeNotification({
      ResourceConfiguration: JSON.stringify({ type: 'meeting-invitation', meetingId: 'mtg-9' }),
    });
    const meetingByType = makeNotification({
      NotificationType: 'Meeting Invitation',
    });

    expect(IsNotificationClickable(meetingByConfig, shared)).toBe(true);
    expect(IsNotificationClickable(meetingByType, shared)).toBe(true);

    const handled = NavigateToNotificationTarget(meetingByConfig, {
      SharedService: shared,
      NavigationService: { OpenNavItem: openNavItem } as unknown as NavigationService,
      AppManager: {
        GetAppByName: (name: string) => (name === 'Meet' ? { ID: 'meet-1', GetColor: () => '#0891b2' } : null),
        GetActiveApp: () => null,
      } as unknown as ApplicationManager,
      Provider: {} as IMetadataProvider,
    });

    expect(handled).toBe(true);
    expect(openNavItem).toHaveBeenCalledWith(
      'meet-1',
      expect.objectContaining({
        DriverClass: 'MeetingsResource',
        Configuration: { meeting: 'mtg-9' },
      }),
      '#0891b2'
    );
  });

  it('returns false for plain informational notifications without a resource or special config', () => {
    const shared = { ResourceTypeByID: vi.fn() } as unknown as SharedService;
    expect(IsNotificationClickable(makeNotification(), shared)).toBe(false);
  });

  it('formats relative timestamps cleanly', () => {
    const now = Date.now();
    expect(FormatRelativeNotificationTime(new Date(now - 20_000))).toBe('just now');
    expect(FormatRelativeNotificationTime(new Date(now - 12 * 60_000))).toBe('12m ago');
    expect(FormatRelativeNotificationTime(new Date(now - 3 * 3_600_000))).toBe('3h ago');
    expect(FormatRelativeNotificationTime(new Date(now - 2 * 86_400_000))).toBe('2d ago');
    expect(FormatRelativeNotificationTime(new Date(now - 10 * 86_400_000))).toBe('');
    expect(FormatRelativeNotificationTime(null)).toBe('');
  });

  it('detaches a stale TransactionGroup before saving a single Read/Unread toggle', async () => {
    const info = new EntityInfo({
      Name: 'MJ: User Notifications',
      Status: 'Active',
      Fields: [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Status: 'Active' },
        { Name: 'Unread', Type: 'bit', IsPrimaryKey: false, Status: 'Active', AllowUpdateAPI: true },
      ],
    });
    const entity = new MJUserNotificationEntity(info);
    entity.ID = 'notif-stale-tg';
    entity.Unread = false;

    const staleGroup = { Status: 'Complete' } as unknown as TransactionGroupBase;
    entity.TransactionGroup = staleGroup;

    let groupDuringSave: TransactionGroupBase | null = staleGroup;
    vi.spyOn(entity, 'Save').mockImplementation(async () => {
      groupDuringSave = entity.TransactionGroup;
      return true;
    });

    const ok = await MarkNotificationAsRead(entity, false, null);

    expect(ok).toBe(true);
    expect(groupDuringSave).toBeNull();
    expect(entity.TransactionGroup).toBeNull();
    expect(entity.Unread).toBe(true);
  });

  it('reverts Unread and returns false when Save() fails', async () => {
    const info = new EntityInfo({
      Name: 'MJ: User Notifications',
      Status: 'Active',
      Fields: [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Status: 'Active' },
        { Name: 'Unread', Type: 'bit', IsPrimaryKey: false, Status: 'Active', AllowUpdateAPI: true },
      ],
    });
    const entity = new MJUserNotificationEntity(info);
    entity.ID = 'notif-fail';
    entity.Unread = false;
    vi.spyOn(entity, 'Save').mockResolvedValue(false);

    const ok = await MarkNotificationAsRead(entity, false, null);

    expect(ok).toBe(false);
    expect(entity.Unread).toBe(false);
  });

  it('HandlePushNotificationToastClick opens the routine conversation when clicking a live UserRoutine toast', async () => {
    const openNavItemByName = vi.fn().mockResolvedValue(undefined);
    const refreshSpy = vi.spyOn(MJNotificationService, 'RefreshUserNotifications').mockResolvedValue(undefined);
    const listSpy = vi.spyOn(MJNotificationService, 'UserNotifications', 'get').mockReturnValue([]);

    try {
      const handled = await HandlePushNotificationToastClick(
        {
          type: 'notification',
          action: 'create',
          notificationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          conversationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          routineId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          resourceConfiguration: {
            type: 'UserRoutine',
            routineId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            conversationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          },
        },
        {
          SharedService: { ResourceTypeByID: vi.fn() } as unknown as SharedService,
          NavigationService: { OpenNavItemByName: openNavItemByName } as unknown as NavigationService,
          AppManager: {
            GetAppByName: (name: string) => (name === 'Chat' ? { ID: 'chat-app-1', GetColor: () => '#2563eb' } : null),
            GetActiveApp: () => null,
          } as unknown as ApplicationManager,
          Provider: {} as IMetadataProvider,
        }
      );

      expect(handled).toBe(true);
      expect(refreshSpy).toHaveBeenCalledTimes(1);
      expect(openNavItemByName).toHaveBeenCalledWith(
        'Conversations',
        { conversationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
        'chat-app-1',
        { queryParams: { conversationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' } }
      );
    } finally {
      refreshSpy.mockRestore();
      listSpy.mockRestore();
    }
  });

  it('HandlePushNotificationToastClick falls back to Routines -> My Routines when no conversationId is present', async () => {
    const openNavItemByName = vi.fn().mockResolvedValue(undefined);
    const refreshSpy = vi.spyOn(MJNotificationService, 'RefreshUserNotifications').mockResolvedValue(undefined);
    const listSpy = vi.spyOn(MJNotificationService, 'UserNotifications', 'get').mockReturnValue([]);

    try {
      const handled = await HandlePushNotificationToastClick(
        {
          type: 'notification',
          action: 'create',
          notificationId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          routineId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        },
        {
          SharedService: { ResourceTypeByID: vi.fn() } as unknown as SharedService,
          NavigationService: { OpenNavItemByName: openNavItemByName } as unknown as NavigationService,
          AppManager: {
            GetAppByName: (name: string) => (name === 'Routines' ? { ID: 'routines-app-1', GetColor: () => '#7c3aed' } : null),
            GetActiveApp: () => null,
          } as unknown as ApplicationManager,
          Provider: {} as IMetadataProvider,
        }
      );

      expect(handled).toBe(true);
      expect(openNavItemByName).toHaveBeenCalledWith(
        'My Routines',
        { routine: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' },
        'routines-app-1'
      );
    } finally {
      refreshSpy.mockRestore();
      listSpy.mockRestore();
    }
  });

  it('NavigateToOSNotificationDeepLink routes entity record, dashboard, and mj:// deep links safely', async () => {
    const openEntityRecord = vi.fn();
    const openDashboard = vi.fn();
    const openNavItemByName = vi.fn().mockResolvedValue(undefined);
    const entityInfo = new EntityInfo({
      Name: 'Accounts',
      Status: 'Active',
      Fields: [{ Name: 'AccountKey', Type: 'uniqueidentifier', IsPrimaryKey: true, Status: 'Active' }],
    });
    const deps = {
      SharedService: { ResourceTypeByID: vi.fn() } as unknown as SharedService,
      NavigationService: {
        OpenEntityRecord: openEntityRecord,
        OpenDashboard: openDashboard,
        OpenNavItemByName: openNavItemByName,
      } as unknown as NavigationService,
      AppManager: {
        GetAppByName: (name: string) => (name === 'Chat' ? { ID: 'chat-app-1' } : null),
        GetActiveApp: () => null,
      } as unknown as ApplicationManager,
      Provider: {
        EntityByName: (name: string) => (name === 'Accounts' ? entityInfo : undefined),
      } as unknown as IMetadataProvider,
    };

    // Entity deep link uses entity's real primary key column (not hardcoded ID)
    const entityHandled = await NavigateToOSNotificationDeepLink(
      {
        Payload: { Id: 'os-1', Title: 'Account Updated', Body: 'Check details' },
        DeepLink: { EntityName: 'Accounts', ResourceRecordId: 'acc-99' },
      },
      deps
    );
    expect(entityHandled).toBe(true);
    expect(openEntityRecord).toHaveBeenCalledWith(
      'Accounts',
      expect.objectContaining({
        KeyValuePairs: [{ FieldName: 'AccountKey', Value: 'acc-99' }],
      })
    );

    // mj://dashboard/:id deep link
    const dashHandled = await NavigateToOSNotificationDeepLink(
      {
        Payload: { Id: 'os-2', Title: 'KPI Alert', Body: 'Threshold crossed' },
        DeepLink: { Url: 'mj://dashboard/dash-77' },
      },
      deps
    );
    expect(dashHandled).toBe(true);
    expect(openDashboard).toHaveBeenCalledWith('dash-77', 'Dashboard');

    // mj://chat/:id deep link
    const chatHandled = await NavigateToOSNotificationDeepLink(
      {
        Payload: { Id: 'os-3', Title: 'Agent Finished', Body: 'Reply ready' },
        DeepLink: { Url: 'mj://chat/conv-88' },
      },
      deps
    );
    expect(chatHandled).toBe(true);
    expect(openNavItemByName).toHaveBeenCalledWith(
      'Conversations',
      { conversationId: 'conv-88' },
      'chat-app-1',
      { queryParams: { conversationId: 'conv-88' } }
    );

    // Unsafe javascript: URL rejected fail-closed
    const unsafeHandled = await NavigateToOSNotificationDeepLink(
      {
        Payload: { Id: 'os-4', Title: 'Bad', Body: 'Unsafe' },
        DeepLink: { Url: 'javascript:alert(1)' },
      },
      deps
    );
    expect(unsafeHandled).toBe(false);
  });

  it('routes DeepLink.Route chat paths through NavigationService', async () => {
    const openNavItemByName = vi.fn().mockResolvedValue(undefined);
    const handled = await NavigateToOSNotificationDeepLink(
      {
        Payload: { Id: 'os-route', Title: 'Reply', Body: 'Done' },
        DeepLink: { Route: '/chat?conversationId=conv-99' },
      },
      {
        SharedService: { ResourceTypeByID: vi.fn() } as unknown as SharedService,
        NavigationService: { OpenNavItemByName: openNavItemByName } as unknown as NavigationService,
        AppManager: { GetAppByName: (n: string) => (n === 'Chat' ? { ID: 'chat-1' } : null) } as unknown as ApplicationManager,
      }
    );
    expect(handled).toBe(true);
    expect(openNavItemByName).toHaveBeenCalledWith(
      'Conversations',
      { conversationId: 'conv-99' },
      'chat-1',
      { queryParams: { conversationId: 'conv-99' } }
    );
  });

  it('routes DeepLink.Route and relative DeepLink.Url across /app/*, /resource/*, and rejects cross-origin URLs', async () => {
    const openEntityRecord = vi.fn();
    const openDashboard = vi.fn();
    const openView = vi.fn();
    const openNavItemByName = vi.fn().mockResolvedValue(undefined);
    const entityInfo = new EntityInfo({
      Name: 'Accounts',
      Status: 'Active',
      Fields: [{ Name: 'AccountKey', Type: 'uniqueidentifier', IsPrimaryKey: true, Status: 'Active' }],
    });
    const deps = {
      SharedService: { ResourceTypeByID: vi.fn() } as unknown as SharedService,
      NavigationService: {
        OpenEntityRecord: openEntityRecord,
        OpenDashboard: openDashboard,
        OpenView: openView,
        OpenNavItemByName: openNavItemByName,
      } as unknown as NavigationService,
      AppManager: {
        GetAppByName: (name: string) => {
          if (name === 'Chat') return { ID: 'chat-app-1' };
          if (name === 'Routines') return { ID: 'routines-app-1' };
          if (name === 'AI') return { ID: 'ai-app-1' };
          return null;
        },
        GetAppByPath: () => null,
        GetActiveApp: () => null,
      } as unknown as ApplicationManager,
      Provider: {
        EntityByName: (name: string) => (name === 'Accounts' ? entityInfo : undefined),
      } as unknown as IMetadataProvider,
    };

    // Route: /app/chat/:id
    expect(
      await NavigateToOSNotificationDeepLink(
        { Payload: { Id: 'r-1', Title: 'T', Body: 'B' }, DeepLink: { Route: '/app/chat/conv-9' } },
        deps
      )
    ).toBe(true);
    expect(openNavItemByName).toHaveBeenLastCalledWith(
      'Conversations',
      { conversationId: 'conv-9' },
      'chat-app-1',
      { queryParams: { conversationId: 'conv-9' } }
    );

    // Relative Url: /app/routines/:id
    expect(
      await NavigateToOSNotificationDeepLink(
        { Payload: { Id: 'r-2', Title: 'T', Body: 'B' }, DeepLink: { Url: '/app/routines/rtn-42' } },
        deps
      )
    ).toBe(true);
    expect(openNavItemByName).toHaveBeenLastCalledWith('My Routines', { routine: 'rtn-42' }, 'routines-app-1');

    // Route: /resource/records/:id?Entity=Accounts
    expect(
      await NavigateToOSNotificationDeepLink(
        { Payload: { Id: 'r-3', Title: 'T', Body: 'B' }, DeepLink: { Route: '/resource/records/acc-5?Entity=Accounts' } },
        deps
      )
    ).toBe(true);
    expect(openEntityRecord).toHaveBeenCalledWith(
      'Accounts',
      expect.objectContaining({ KeyValuePairs: [{ FieldName: 'AccountKey', Value: 'acc-5' }] })
    );

    // Route: /app/dashboards/:id and mj://approval/:id
    expect(
      await NavigateToOSNotificationDeepLink(
        { Payload: { Id: 'r-4', Title: 'T', Body: 'B' }, DeepLink: { Route: '/app/dashboards/dash-8' } },
        deps
      )
    ).toBe(true);
    expect(openDashboard).toHaveBeenCalledWith('dash-8', 'Dashboard');

    expect(
      await NavigateToOSNotificationDeepLink(
        { Payload: { Id: 'r-5', Title: 'T', Body: 'B' }, DeepLink: { Url: 'mj://approval/req-7' } },
        deps
      )
    ).toBe(true);
    expect(openNavItemByName).toHaveBeenLastCalledWith('Agent Requests', { requestId: 'req-7' }, 'ai-app-1');

    // Cross-origin HTTP URL rejected fail-closed
    expect(
      await NavigateToOSNotificationDeepLink(
        { Payload: { Id: 'r-6', Title: 'T', Body: 'B' }, DeepLink: { Url: 'https://evil.example/app/chat/conv-9' } },
        deps
      )
    ).toBe(false);
  });
});
