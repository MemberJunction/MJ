import { describe, it, expect } from 'vitest';
import { filter, firstValueFrom, map } from 'rxjs';
import { WhiteboardState } from '../lib/whiteboard-state';

describe('ng-whiteboard WhiteboardState facade', () => {
  it('FromJSON preserves CurrentSeq, round-trips ToJSON identically across repeated cycles, and reports empty BuildSceneDelta', () => {
    const original = new WhiteboardState();
    original.AddItem({ Kind: 'sticky', X: 10, Y: 20, W: 160, H: 120, Text: 'Hello' }, 'user');
    const savedSeq = original.CurrentSeq;
    expect(savedSeq).toBe(1);
    const savedJson = original.ToJSON();

    let currentJson = savedJson;
    for (let cycle = 0; cycle < 5; cycle++) {
      const restored = WhiteboardState.FromJSON(currentJson);
      expect(restored).toBeInstanceOf(WhiteboardState);
      expect(restored.CurrentSeq).toBe(savedSeq);
      expect(restored.ToJSON()).toBe(savedJson);

      const delta = restored.BuildSceneDelta(savedSeq);
      expect(delta.reset).toBeFalsy();
      expect(delta.added).toHaveLength(0);
      expect(delta.updated).toHaveLength(0);
      expect(delta.removed).toHaveLength(0);

      currentJson = restored.ToJSON();
    }
  });

  it('FromJSON throws on malformed JSON or invalid payloads', () => {
    expect(() => WhiteboardState.FromJSON('{not-json')).toThrow();
    expect(() => WhiteboardState.FromJSON('[]')).toThrow('WhiteboardState.FromJSON: malformed payload');
  });

  it('exposes real RxJS Observable streams supporting .pipe() and firstValueFrom()', async () => {
    const state = new WhiteboardState();
    const nextKindPromise = firstValueFrom(
      state.ItemAdded$.pipe(
        filter((e) => e.Author === 'user'),
        map((e) => e.Item.Kind),
      ),
    );
    state.AddItem({ Kind: 'sticky', X: 0, Y: 0, W: 120, H: 80, Text: 'RxJS works' }, 'user');
    await expect(nextKindPromise).resolves.toBe('sticky');
  });
});
