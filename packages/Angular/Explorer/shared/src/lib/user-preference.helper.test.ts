import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  ReadUserJsonSetting,
  WriteUserJsonSetting,
  WriteUserJsonSettingDebounced,
  FlushPendingUserJsonSetting,
  CancelPendingUserJsonSetting,
} from './user-preference.helper';

interface SampleLayoutPref {
  width: number;
  collapsed: boolean;
}

const DEFAULT_PREF: SampleLayoutPref = { width: 260, collapsed: false };

describe('user-preference.helper (UserInfoEngine backed)', () => {
  let store: Map<string, string>;

  beforeEach(() => {
    vi.useFakeTimers();
    store = new Map<string, string>();
    const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
    mockEngine.GetSetting = (k: string) => store.get(k);
    mockEngine.SetSetting = async (k: string, v: string): Promise<boolean> => {
      store.set(k, v);
      return true;
    };
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);
  });

  afterEach(() => {
    CancelPendingUserJsonSetting();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns defaultValue when setting is missing or contains invalid JSON', () => {
    expect(ReadUserJsonSetting('mj.test.pref', DEFAULT_PREF)).toEqual(DEFAULT_PREF);

    store.set('mj.test.pref', '{not valid json');
    expect(ReadUserJsonSetting('mj.test.pref', DEFAULT_PREF)).toEqual(DEFAULT_PREF);
  });

  it('merges parsed objects with defaultValue or runs custom normalize function', () => {
    store.set('mj.test.pref', JSON.stringify({ width: 340 }));
    expect(ReadUserJsonSetting('mj.test.pref', DEFAULT_PREF)).toEqual({
      width: 340,
      collapsed: false,
    });

    const normalized = ReadUserJsonSetting(
      'mj.test.pref',
      DEFAULT_PREF,
      (raw) => {
        const obj = raw as Partial<SampleLayoutPref>;
        return {
          width: typeof obj.width === 'number' ? Math.max(180, Math.min(480, obj.width)) : 260,
          collapsed: Boolean(obj.collapsed),
        };
      }
    );
    expect(normalized).toEqual({ width: 340, collapsed: false });
  });

  it('debounces rapid writes per key and persists only the latest value via UserInfoEngine', async () => {
    WriteUserJsonSettingDebounced('mj.layout.v1', { width: 280, collapsed: false }, 300);
    WriteUserJsonSettingDebounced('mj.layout.v1', { width: 310, collapsed: false }, 300);
    WriteUserJsonSettingDebounced('mj.layout.v1', { width: 360, collapsed: true }, 300);

    expect(store.has('mj.layout.v1')).toBe(false);

    await vi.advanceTimersByTimeAsync(300);
    expect(JSON.parse(store.get('mj.layout.v1') ?? '{}')).toEqual({
      width: 360,
      collapsed: true,
    });
  });

  it('flushes pending debounced writes immediately via FlushPendingUserJsonSetting', async () => {
    WriteUserJsonSettingDebounced('mj.layout.a', { width: 220, collapsed: false }, 500);
    WriteUserJsonSettingDebounced('mj.layout.b', { width: 410, collapsed: true }, 500);

    await FlushPendingUserJsonSetting('mj.layout.a');
    expect(store.has('mj.layout.a')).toBe(true);
    expect(store.has('mj.layout.b')).toBe(false);

    await FlushPendingUserJsonSetting();
    expect(JSON.parse(store.get('mj.layout.b') ?? '{}')).toEqual({ width: 410, collapsed: true });
  });

  it('cancels pending debounced write when immediate WriteUserJsonSetting is invoked', async () => {
    WriteUserJsonSettingDebounced('mj.layout.v1', { width: 200, collapsed: false }, 400);
    await WriteUserJsonSetting('mj.layout.v1', { width: 450, collapsed: true });
    await vi.advanceTimersByTimeAsync(500);

    expect(JSON.parse(store.get('mj.layout.v1') ?? '{}')).toEqual({
      width: 450,
      collapsed: true,
    });
  });

  it('returns defaultValue when UserInfoEngine.GetSetting throws a permission error', () => {
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation(() => {
      throw new Error('Permission denied on MJ: User Settings');
    });
    expect(ReadUserJsonSetting('mj.test.pref', DEFAULT_PREF)).toEqual(DEFAULT_PREF);
  });
});
