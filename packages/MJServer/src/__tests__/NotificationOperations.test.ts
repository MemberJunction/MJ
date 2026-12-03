import { describe, it, expect, vi, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { NotificationEngine } from '@memberjunction/notifications';
import { NotificationsListChatAppsServerOperation } from '../operations/NotificationOperations.js';

const user = { ID: 'user-1', Type: 'User' } as unknown as UserInfo;
const provider = {} as unknown as IMetadataProvider;

function listChatApps() {
  return new NotificationsListChatAppsServerOperation().ExecuteServer({}, { provider, user, emitProgress: vi.fn() });
}

describe('NotificationsListChatAppsServerOperation', () => {
  afterEach(() => {
    NotificationEngine.Instance.UnregisterMessagingSender('Teams');
  });

  it('returns the chat apps that send notifications on the Messaging channel', async () => {
    NotificationEngine.Instance.RegisterMessagingSender({ PlatformName: 'Teams', SendNotification: vi.fn().mockResolvedValue(true) });

    const result = await listChatApps();

    expect(result.Success).toBe(true);
    expect(result.Output).toEqual({ PlatformNames: ['Teams'] });
  });

  it('returns an empty list when no chat app is set up', async () => {
    const result = await listChatApps();

    expect(result.Success).toBe(true);
    expect(result.Output).toEqual({ PlatformNames: [] });
  });
});
