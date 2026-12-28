import '@angular/compiler';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { firstValueFrom } from 'rxjs';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJArtifactEntity } from '@memberjunction/core-entities';
import { ArtifactStateService } from '../lib/services/artifact-state.service';
import { ArtifactPermissionService } from '../lib/services/artifact-permission.service';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const TEST_USER = { ID: 'user-1', Name: 'Test User' } as UserInfo;

describe('ArtifactStateService concurrency and invalidation guards', () => {
  let service: ArtifactStateService;
  let permissionService: ArtifactPermissionService;

  beforeEach(() => {
    permissionService = {
      Provider: null,
      checkPermission: vi.fn().mockResolvedValue(true),
    } as unknown as ArtifactPermissionService;
    service = new ArtifactStateService(permissionService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('discards stale OpenArtifactByVersionId when OpenArtifact selects another artifact before load completes', async () => {
    const versionLoad = deferred<boolean>();
    const fakeVersion = {
      ArtifactID: 'A1',
      VersionNumber: 1,
      Load: vi.fn().mockReturnValue(versionLoad.promise),
    };
    service.Provider = {
      GetEntityObject: vi.fn().mockResolvedValue(fakeVersion),
    } as unknown as IMetadataProvider;

    const openA1Promise = service.OpenArtifactByVersionId('ver-A1');
    service.OpenArtifact('A2', 3);

    versionLoad.resolve(true);
    await openA1Promise;

    expect(await firstValueFrom(service.ActiveArtifactId$)).toBe('A2');
    expect(await firstValueFrom(service.ActiveVersionNumber$)).toBe(3);
    expect(await firstValueFrom(service.IsPanelOpen$)).toBe(true);
  });

  it('discards stale OpenArtifactByVersionId when CloseArtifact runs before load completes', async () => {
    const versionLoad = deferred<boolean>();
    const fakeVersion = {
      ArtifactID: 'A1',
      VersionNumber: 1,
      Load: vi.fn().mockReturnValue(versionLoad.promise),
    };
    service.Provider = {
      GetEntityObject: vi.fn().mockResolvedValue(fakeVersion),
    } as unknown as IMetadataProvider;

    const openA1Promise = service.OpenArtifactByVersionId('ver-A1');
    service.CloseArtifact();

    versionLoad.resolve(true);
    await openA1Promise;

    expect(await firstValueFrom(service.ActiveArtifactId$)).toBeNull();
    expect(await firstValueFrom(service.IsPanelOpen$)).toBe(false);
  });

  it('does not open a deleted artifact when OpenArtifactByVersionId resolves after DeleteArtifact', async () => {
    const versionLoad = deferred<boolean>();
    const fakeVersion = {
      ArtifactID: 'A1',
      VersionNumber: 1,
      Load: vi.fn().mockReturnValue(versionLoad.promise),
    };
    const fakeArtifact = {
      ID: 'A1',
      Load: vi.fn().mockResolvedValue(true),
      Delete: vi.fn().mockResolvedValue(true),
    };
    service.Provider = {
      GetEntityObject: vi.fn(async (entityName: string) =>
        entityName === 'MJ: Artifact Versions' ? fakeVersion : fakeArtifact,
      ),
    } as unknown as IMetadataProvider;

    service.CacheArtifact(fakeArtifact as unknown as MJArtifactEntity);
    const openA1Promise = service.OpenArtifactByVersionId('ver-A1');

    await service.DeleteArtifact('A1', TEST_USER);

    versionLoad.resolve(true);
    await openA1Promise;

    expect(await firstValueFrom(service.ActiveArtifactId$)).toBeNull();
    expect(await firstValueFrom(service.IsPanelOpen$)).toBe(false);
  });

  it('does not resurrect a deleted or cleared artifact when an earlier LoadArtifact resolves', async () => {
    const loadGate = deferred<boolean>();
    const loadedArtifact = {
      ID: 'A1',
      Name: 'Stale Artifact',
      Load: vi.fn().mockReturnValue(loadGate.promise),
    };
    const deleteArtifactEntity = {
      ID: 'A1',
      Load: vi.fn().mockResolvedValue(true),
      Delete: vi.fn().mockResolvedValue(true),
    };
    let getCount = 0;
    service.Provider = {
      GetEntityObject: vi.fn(async () => {
        getCount++;
        return getCount === 1 ? loadedArtifact : deleteArtifactEntity;
      }),
    } as unknown as IMetadataProvider;

    const loadPromise = service.LoadArtifact('A1', TEST_USER);
    await service.DeleteArtifact('A1', TEST_USER);

    loadGate.resolve(true);
    await loadPromise;

    service.OpenArtifact('A1');
    expect(await firstValueFrom(service.ActiveArtifact$)).toBeNull();
  });

  it('does not re-cache an artifact loaded before ClearCache()', async () => {
    const loadGate = deferred<boolean>();
    const loadedArtifact = {
      ID: 'A2',
      Name: 'Cleared Artifact',
      Load: vi.fn().mockReturnValue(loadGate.promise),
    };
    service.Provider = {
      GetEntityObject: vi.fn().mockResolvedValue(loadedArtifact),
    } as unknown as IMetadataProvider;

    const loadPromise = service.LoadArtifact('A2', TEST_USER);
    service.ClearCache();

    loadGate.resolve(true);
    await loadPromise;

    service.OpenArtifact('A2');
    expect(await firstValueFrom(service.ActiveArtifact$)).toBeNull();
  });
});
