/**
 * The core forms bundle is loaded on demand by the NAME of the base class a caller asks for. A
 * minified build shortens that name, so each base class must record its real one, or no record form
 * can be found until something else happens to load the bundle.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GetClassName, MJGlobal } from '@memberjunction/global';
import * as BaseForms from '@memberjunction/ng-base-forms';
import { LazyModuleRegistry } from './lazy-module-registry';

/** The base classes ng-explorer-modules registers for the bundle, read from its source because it depends on this package. */
function wildcardBaseClassNames(): string[] {
  const source = readFileSync(
    resolve(__dirname, '../../../../explorer-modules/src/lib/explorer-modules.module.ts'),
    'utf8',
  );
  const list = /CORE_FORMS_WILDCARD_BASE_CLASSES[^=]*=\s*\[([^\]]*)\]/.exec(source)?.[1] ?? '';
  return Array.from(list.matchAll(/'([^']+)'/g), (match) => match[1]);
}

const NAMES = wildcardBaseClassNames();

describe('on-demand core forms bundle in a minified build', () => {
  const originalNames = new Map<object, PropertyDescriptor>();

  /** Gives the real class the kind of name a minifier leaves behind. */
  function minifyName(baseClass: object): void {
    originalNames.set(baseClass, Object.getOwnPropertyDescriptor(baseClass, 'name')!);
    Object.defineProperty(baseClass, 'name', { value: 'e', configurable: true });
  }

  afterEach(() => {
    for (const [baseClass, descriptor] of originalNames) {
      Object.defineProperty(baseClass, 'name', descriptor);
    }
    originalNames.clear();
  });

  it('finds the registered base classes', () => {
    expect(NAMES).toContain('BaseFormComponent');
  });

  it.each(NAMES)('loads the bundle for %s when its runtime name is shortened', async (name) => {
    const baseClass = (BaseForms as Record<string, unknown>)[name];
    expect(baseClass, `${name} is not exported by ng-base-forms`).toBeTypeOf('function');
    minifyName(baseClass as object);
    expect(GetClassName(baseClass)).toBe(name);

    const load = vi.fn(async () => {});
    const registry = new LazyModuleRegistry();
    registry.RegisterWildcard(name, { chunkId: 'core-forms', load });
    registry.WireToClassFactory();
    await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(baseClass, `Not Registered ${name}`);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
