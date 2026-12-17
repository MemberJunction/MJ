import type { IMetadataProvider } from '@memberjunction/core';
import { MJEnvironmentEntityExtended } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { BaseApplication } from '@memberjunction/ng-base-application';
import { Subscription } from 'rxjs';
import { ScheduleBrowserIdleWork } from '../services/browser-idle';

type LibraryHost = Pick<BaseApplication, 'Status' | 'GetNavItems'>;

/** Only a visible, authorized Chat app with a Library menu item should initiate a read. */
export function ScheduleLibraryWarmup(
  provider: IMetadataProvider,
  activeApp: () => LibraryHost | null,
  prewarm: (environmentId: string) => void,
): Subscription {
  const userId = provider.CurrentUser?.ID;
  if (!userId) return Subscription.EMPTY;
  const work = new Subscription();
  const prepare = async (): Promise<void> => {
    if (work.closed || !UUIDsEqual(provider.CurrentUser?.ID, userId)) return;
    const app = activeApp();
    if (app?.Status !== 'Active') return;
    const nav = await app.GetNavItems();
    if (work.closed || activeApp() !== app || !UUIDsEqual(provider.CurrentUser?.ID, userId)) return;
    const library = nav.find(item =>
      (item.DriverClass === 'ChatCollectionsResource' || item.DriverClass === 'LibraryResource')
      && (!item.Status || item.Status === 'Active')
    );
    if (!library) return;
    const environmentId = library.Configuration?.['environmentId'];
    if (environmentId != null && typeof environmentId !== 'string') return;
    prewarm(environmentId || MJEnvironmentEntityExtended.DefaultEnvironmentID);
  };
  work.add(ScheduleBrowserIdleWork(() => {
    void prepare().catch(error => console.warn('[Chat] Could not prepare the Library view.', error));
  }));
  return work;
}
