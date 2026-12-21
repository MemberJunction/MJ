import type { IMetadataProvider } from '@memberjunction/core';
import { ConversationEngine, MJEnvironmentEntityExtended } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { BaseApplication } from '@memberjunction/ng-base-application';
import { Subscription } from 'rxjs';
import { ScheduleBrowserIdleWork } from '../services/browser-idle';

const CHAT_DRIVER = 'ChatConversationsResource';

type ChatApp = Pick<BaseApplication, 'DefaultNavItems' | 'GetNavItems' | 'Status'>;

/**
 * Warm only the sidebar of a granted Chat resource. Limit discovery to declared
 * candidates so startup never needs to initialize other apps' dynamic navigation.
 * The actual menu and session scope can change while waiting for browser idle.
 */
export function ScheduleChatWarmup(
  apps: readonly ChatApp[],
  provider: IMetadataProvider,
  canWarm: () => boolean
): Subscription {
  const app = apps.find(a => a.Status === 'Active' && a.DefaultNavItems?.includes(CHAT_DRIVER));
  const userId = provider.CurrentUser?.ID;
  if (!app || !userId || !canWarm()) return Subscription.EMPTY;

  const work = new Subscription();
  const stillAllowed = (): boolean => !work.closed && canWarm() && UUIDsEqual(provider.CurrentUser?.ID, userId);
  const warm = async (): Promise<void> => {
    if (!stillAllowed()) return;
    const items = await app.GetNavItems();
    const chat = items.find(item => item.DriverClass === CHAT_DRIVER && (!item.Status || item.Status === 'Active'));
    if (!chat || !stillAllowed()) return;
    const environmentId = chat.Configuration?.['environmentId'];
    if (environmentId != null && typeof environmentId !== 'string') return;
    await ConversationEngine.Instance.PrewarmConversations(
      environmentId || MJEnvironmentEntityExtended.DefaultEnvironmentID, provider.CurrentUser, provider
    );
  };
  work.add(ScheduleBrowserIdleWork(() => {
    void warm().catch(error => console.warn('[Explorer] Could not prewarm Chat. Opening Chat will retry.', error));
  }));
  return work;
}
