import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { EntityViewerComponent } from './entity-viewer.component';

function createViewerForEntity(entityName: string): EntityViewerComponent {
  const viewer = Object.create(EntityViewerComponent.prototype) as EntityViewerComponent;
  const mockEntity = { Name: entityName, ID: 'entity-1', Fields: [] } as unknown as EntityInfo;
  Object.defineProperty(viewer, 'EffectiveEntity', {
    get: () => mockEntity,
    configurable: true,
  });
  (viewer as unknown as { PreferredDetailRowHeightPx: number | null }).PreferredDetailRowHeightPx = null;
  (viewer as unknown as { loadedDetailHeightEntityKey: string }).loadedDetailHeightEntityKey = '';
  return viewer;
}

describe('EntityViewerComponent per-entity Master-Detail row height persistence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists and resets per-entity detail row height strictly via UserInfoEngine.Instance', () => {
    const settings = new Map<string, string>();
    const setSetting = vi.fn(async (key: string, val: string) => {
      settings.set(key, val);
      return true;
    });
    const deleteSetting = vi.fn(async (key: string) => {
      settings.delete(key);
      return true;
    });
    const getSetting = vi.fn((key: string) => settings.get(key));

    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      GetSetting: getSetting,
      SetSetting: setSetting,
      DeleteSetting: deleteSetting,
    } as unknown as UserInfoEngine);

    const viewer = createViewerForEntity('MC: People');
    const key = viewer.BuildDetailRowHeightSettingKey('MC: People');
    expect(key).toBe('MJ.Grid.DetailRowHeight.MC_People');

    viewer.OnDataViewerDetailRowHeightChanged(440);
    expect(viewer.PreferredDetailRowHeightPx).toBe(440);
    expect(setSetting).toHaveBeenCalledWith(key, '440');

    // Fresh instance loads persisted height from UserInfoEngine
    const reloaded = createViewerForEntity('MC: People');
    (reloaded as unknown as { loadPreferredDetailRowHeight: () => void }).loadPreferredDetailRowHeight();
    expect(reloaded.PreferredDetailRowHeightPx).toBe(440);

    // Resetting to null deletes the setting
    reloaded.OnDataViewerDetailRowHeightChanged(null);
    expect(reloaded.PreferredDetailRowHeightPx).toBeNull();
    expect(deleteSetting).toHaveBeenCalledWith(key);
  });
});
