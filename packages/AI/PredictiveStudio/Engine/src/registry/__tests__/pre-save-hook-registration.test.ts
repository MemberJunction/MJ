/**
 * `PreSaveHookRegistration` puts every Predictive Studio `PreSave` guard behind one data hook. Every MJ save awaits each
 * registered `PreSave` hook in turn, so a hook per guard delays every save in the process — a prompt run's INSERT among
 * them, long enough for its completion to land while the INSERT is in flight and go unpriced. The one dispatcher answers
 * a save of an entity no guard watches synchronously, and runs only the guards of the saved entity otherwise.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { GetDataHooks, type BaseEntity, type PreSaveHook } from '@memberjunction/core';
import { PreSaveHookRegistration } from '../pre-save-hook-registration';

const MARK_A = Symbol.for('@memberjunction/predictive-studio:test-guard-a');
const MARK_B = Symbol.for('@memberjunction/predictive-studio:test-guard-b');

/** A saved entity double: only `EntityInfo.Name` is read by the dispatcher. */
function entityNamed(name: string): BaseEntity {
  return { EntityInfo: { Name: name } } as unknown as BaseEntity;
}

/** The registered PS dispatcher hooks. */
function dispatchers(): PreSaveHook[] {
  return GetDataHooks<PreSaveHook>('PreSave').filter((h) => Object.prototype.hasOwnProperty.call(h, PreSaveHookRegistration.DispatcherMark));
}

afterEach(() => {
  PreSaveHookRegistration.Unregister(MARK_A);
  PreSaveHookRegistration.Unregister(MARK_B);
});

describe('PreSaveHookRegistration — one data hook for every guard', () => {
  it('two guards on different entities register one PreSave data hook', () => {
    const before = GetDataHooks<PreSaveHook>('PreSave').length;
    PreSaveHookRegistration.RegisterOnce(MARK_A, () => true, ['MJ: Feature Values']);
    PreSaveHookRegistration.RegisterOnce(MARK_B, () => true, ['MJ: ML Models', 'MJ: ML Training Runs']);
    expect(dispatchers()).toHaveLength(1);
    expect(GetDataHooks<PreSaveHook>('PreSave').length - before).toBeLessThanOrEqual(1);
  });

  it('a save of an entity no guard watches is answered synchronously with true (no Promise)', () => {
    let ran = false;
    PreSaveHookRegistration.RegisterOnce(MARK_A, () => { ran = true; return 'refused'; }, ['MJ: Feature Values']);
    const result = dispatchers()[0](entityNamed('MJ: AI Prompt Runs'), undefined);
    expect(result).toBe(true);
    expect(ran).toBe(false);
  });

  it("a save of a watched entity runs that entity's guards and returns the first refusal", async () => {
    const order: string[] = [];
    PreSaveHookRegistration.RegisterOnce(MARK_A, async () => { order.push('a'); return true; }, ['MJ: ML Models']);
    PreSaveHookRegistration.RegisterOnce(MARK_B, () => { order.push('b'); return 'b refuses'; }, ['MJ: ML Models']);
    expect(await dispatchers()[0](entityNamed('MJ: ML Models'), undefined)).toBe('b refuses');
    expect(order).toEqual(['a', 'b']);
  });

  it('a guard runs only for the entities it registered', async () => {
    PreSaveHookRegistration.RegisterOnce(MARK_A, () => 'a refuses', ['MJ: ML Models']);
    PreSaveHookRegistration.RegisterOnce(MARK_B, () => true, ['MJ: Feature Values']);
    expect(await dispatchers()[0](entityNamed('MJ: Feature Values'), undefined)).toBe(true);
  });

  it('RegisterOnce is once per mark; HooksMarked returns the guard; Unregister removes it and, with the last guard, the dispatcher', () => {
    const guard: PreSaveHook = () => true;
    expect(PreSaveHookRegistration.RegisterOnce(MARK_A, guard, ['MJ: ML Models'])).toBe(true);
    expect(PreSaveHookRegistration.RegisterOnce(MARK_A, () => false, ['MJ: ML Models'])).toBe(false);
    expect(PreSaveHookRegistration.HooksMarked(MARK_A)).toEqual([guard]);
    expect(PreSaveHookRegistration.IsRegistered(MARK_A)).toBe(true);
    const others = PreSaveHookRegistration.RegisteredMarks().filter((m) => m !== MARK_A).length;
    expect(PreSaveHookRegistration.Unregister(MARK_A)).toBe(true);
    expect(PreSaveHookRegistration.IsRegistered(MARK_A)).toBe(false);
    expect(dispatchers()).toHaveLength(others === 0 ? 0 : 1);
  });
});
