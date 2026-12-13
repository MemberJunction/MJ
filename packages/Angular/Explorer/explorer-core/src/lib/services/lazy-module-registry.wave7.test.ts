import { describe, it, expect, vi, afterEach } from 'vitest';
import { LazyModuleRegistry, LazyFeatureChunk } from './lazy-module-registry';

describe('LazyModuleRegistry — Wildcard Registration & Idle Prefetch (Wave 7)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('resolves wildcard base-class chunks including minified/suffixed class names', async () => {
    const registry = new LazyModuleRegistry();
    const loadSpy = vi.fn(async () => {});
    const formsChunk: LazyFeatureChunk = {
      chunkId: '@memberjunction/ng-core-entity-forms',
      load: loadSpy,
    };
    registry.RegisterWildcard('BaseFormComponent', formsChunk);

    expect(await registry.Load('BaseFormComponent::MJ: Users')).toBe(true);
    expect(loadSpy).toHaveBeenCalledTimes(1);

    // Minified/compiled base-class variants hit the same normalized wildcard & dedupe via loadedChunks
    expect(await registry.Load('_BaseFormComponent::MJ: Roles')).toBe(true);
    expect(await registry.Load('BaseFormComponent2::MJ: Conversations')).toBe(true);
    expect(loadSpy).toHaveBeenCalledTimes(1);

    // Unrelated base classes return false
    expect(await registry.Load('UnrelatedBase::Foo')).toBe(false);
    expect(registry.GetSnapshot().chunks).toEqual([
      { chunkId: '@memberjunction/ng-core-entity-forms', loaded: true, keys: ['BaseFormComponent::*'] },
    ]);
  });

  it('prefers exact and subclass-key matches over wildcard fallbacks', async () => {
    const registry = new LazyModuleRegistry();
    const exactLoad = vi.fn(async () => {});
    const wildcardLoad = vi.fn(async () => {});

    registry.Register('BaseFormComponent::MJ: Special', { chunkId: 'special-chunk', load: exactLoad });
    registry.RegisterWildcard('BaseFormComponent', { chunkId: 'wildcard-chunk', load: wildcardLoad });

    expect(await registry.Load('BaseFormComponent::MJ: Special')).toBe(true);
    expect(exactLoad).toHaveBeenCalledTimes(1);
    expect(wildcardLoad).toHaveBeenCalledTimes(0);
  });

  it('schedules low-priority idle background prefetch once and swallows transient errors cleanly', async () => {
    vi.useFakeTimers();
    const registry = new LazyModuleRegistry();
    const okLoad = vi.fn(async () => {});
    const failOnceLoad = vi.fn()
      .mockRejectedValueOnce(new Error('transient network blip'))
      .mockResolvedValueOnce(undefined);

    registry.Register('BaseResourceComponent::ChatConversationsResource', {
      chunkId: 'conv-chunk',
      load: okLoad,
    });
    registry.RegisterWildcard('BaseFormComponent', {
      chunkId: 'forms-chunk',
      load: failOnceLoad,
    });

    // Ensure fallback timer path runs cleanly when requestIdleCallback is absent
    const prevRic = (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback;
    delete (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback;
    try {
      registry.ScheduleIdlePrefetch(['conv-chunk', 'forms-chunk', 'unregistered-chunk']);
      // Calling a second time while scheduled is a no-op
      registry.ScheduleIdlePrefetch(['conv-chunk', 'forms-chunk']);

      await vi.advanceTimersByTimeAsync(2000);
      expect(okLoad).toHaveBeenCalledTimes(1);
      expect(failOnceLoad).toHaveBeenCalledTimes(1);

      // Failed chunk can still be retried on explicit navigation
      expect(await registry.Load('BaseFormComponent::MJ: Users')).toBe(true);
      expect(failOnceLoad).toHaveBeenCalledTimes(2);
    } finally {
      if (prevRic !== undefined) {
        (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback = prevRic;
      }
    }
  });
});
