import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import { RecentAccessService } from '../lib/recent-access.service';

/**
 * Every anonymous magic-link visitor signs in as one shared Anonymous user, so an access log
 * written for that user would be read back by every other visitor. Such a session logs nothing.
 */
function providerFor(userId: string): { provider: IMetadataProvider; entitiesRead: ReturnType<typeof vi.fn> } {
  const entitiesRead = vi.fn(() => []);
  const provider = {
    CurrentUser: { ID: userId },
    get Entities() { return entitiesRead(); },
  } as unknown as IMetadataProvider;
  return { provider, entitiesRead };
}

describe('RecentAccessService.LogAccess', () => {
  it('writes nothing for the shared anonymous user', async () => {
    const { provider, entitiesRead } = providerFor('273910df-28f1-45c1-a8f8-6e9ad8e5f008');
    const service = new RecentAccessService();
    service.Provider = provider;

    await service.LogAccess('MJ: Actions', 'record-1');

    expect(entitiesRead).not.toHaveBeenCalled();
  });

  it('goes on to log for a named user', async () => {
    const { provider, entitiesRead } = providerFor('U0000000-0000-0000-0000-000000000001');
    const service = new RecentAccessService();
    service.Provider = provider;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await service.LogAccess('MJ: Actions', 'record-1');

    expect(entitiesRead).toHaveBeenCalled();
  });
});
