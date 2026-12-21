import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { HomeAppPinService } from '../home-pin.service';
import type { HomeAppPinnedItem } from '../home-pin.types';

describe('HomeAppPinService.LoadPins', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('awaits UserInfoEngine.Instance.Config(false) before reading HomeApp.PinnedItems and deduplicates concurrent loads', async () => {
    let settingsReady = false;
    let resolveConfig!: () => void;
    const configPromise = new Promise<void>((resolve) => {
      resolveConfig = () => {
        settingsReady = true;
        resolve();
      };
    });

    const samplePins: HomeAppPinnedItem[] = [
      {
        Id: 'pin-2',
        DisplayName: 'CFO Dashboard',
        ResourceType: 'Dashboards',
        Configuration: { dashboardId: 'dash-2' },
        Sequence: 1,
        PinnedAt: '2026-12-11T00:00:00.000Z',
      },
      {
        Id: 'pin-1',
        DisplayName: 'CEO Dashboard',
        ResourceType: 'Dashboards',
        Configuration: { dashboardId: 'dash-1' },
        Sequence: 0,
        PinnedAt: '2026-12-11T00:00:00.000Z',
      },
    ];

    const configSpy = vi.spyOn(UserInfoEngine.Instance, 'Config').mockImplementation(() => configPromise);
    const getSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) => {
      if (key === 'HomeApp.PinnedItems' && settingsReady) {
        return JSON.stringify(samplePins);
      }
      return undefined;
    });

    const service = new HomeAppPinService();
    const firstLoad = service.LoadPins();
    const secondLoad = service.LoadPins();

    // Still waiting on UserInfoEngine.Config(false); GetSetting must not have run prematurely
    expect(configSpy).toHaveBeenCalledTimes(1);
    expect(configSpy).toHaveBeenCalledWith(false);
    expect(getSettingSpy).not.toHaveBeenCalled();

    resolveConfig();
    await Promise.all([firstLoad, secondLoad]);

    expect(getSettingSpy).toHaveBeenCalledTimes(1);
    expect(service.Pins$.value.map((p) => p.Id)).toEqual(['pin-1', 'pin-2']);

    // Subsequent call after loaded returns immediately without re-running Config
    await service.LoadPins();
    expect(configSpy).toHaveBeenCalledTimes(1);
  });
});
