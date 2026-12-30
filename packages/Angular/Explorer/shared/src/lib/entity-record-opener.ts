import type { CompositeKey } from '@memberjunction/core';
import { MJGlobal, type ClassRegistration } from '@memberjunction/global';
import * as MJGlobalNamespace from '@memberjunction/global';
import type { NavigationOptions } from './navigation.interfaces';
import type { NavigationService } from './navigation.service';

/**
 * Resolves `@RequiresSubclass()` from `@memberjunction/global` while tolerating partial
 * Vitest mocks of `@memberjunction/global` that omit `RequiresSubclass`, applying the exact
 * same own-property marker so runtime `ClassRequiresSubclass` semantics never degrade.
 */
function RequiresSubclass(): (constructor: Function) => void {
  try {
    const decorator = (MJGlobalNamespace as { RequiresSubclass?: () => (ctor: Function) => void }).RequiresSubclass;
    if (typeof decorator === 'function') {
      return decorator();
    }
  } catch {
    // Partial test mocks of @memberjunction/global may omit RequiresSubclass
  }
  return (constructor: Function) => {
    Object.defineProperty(constructor, '__mj_RequiresSubclass', {
      value: true,
      enumerable: false,
      configurable: false,
      writable: false,
    });
  };
}

/**
 * Minimal contract read off the optional `globalThis.__mj_lazy_registry__` hook populated by
 * `LazyModuleRegistry.WireToClassFactory()` in `@memberjunction/ng-explorer-core`.
 * Kept structural here so `@memberjunction/ng-shared` never depends on `explorer-core`.
 */
interface LazyOpenerRegistryLookup {
  Has?(compoundKey: string): boolean;
  HasUnloaded?(compoundKey: string): boolean;
  LoadExact?(compoundKey: string): Promise<boolean>;
}

/**
 * Pluggable base class for entity-specific record openers invoked by
 * {@link NavigationService.OpenEntityRecord}.
 *
 * Applications (including downstream OpenApps) register subclasses with `@RegisterClassEx`:
 *
 * ```typescript
 * @RegisterClassEx(BaseEntityRecordOpener, {
 *   key: 'MJ: Inbox Threads',
 *   priority: 100,
 * })
 * export class InboxThreadRecordOpener extends BaseEntityRecordOpener {
 *   public async Open(
 *     navigationService: NavigationService,
 *     entityName: string,
 *     compositeKey: CompositeKey,
 *     options?: NavigationOptions
 *   ): Promise<boolean> {
 *     // Navigate directly to the owning app surface and return true
 *   }
 * }
 * ```
 *
 * Multiple openers may register for the same entity name. `NavigationService.OpenEntityRecord`
 * loads any unresolved lazy opener chunks for the entity, then tries all matching registrations
 * in descending `Priority` order (with later registrations winning equal-priority ties).
 * Returning `true` signals that navigation was handled and suppresses opening the generic Entity
 * Form; returning `false` (or throwing) falls through to the next lower-priority opener and
 * ultimately to the standard Entity Form unless `BeforeNavigate$` canceled the destination.
 *
 * Callers that explicitly want the raw database Entity Form (such as Data Explorer) pass
 * `{ ForceEntityForm: true }` in {@link NavigationOptions}.
 */
@RequiresSubclass()
export abstract class BaseEntityRecordOpener {
  /**
   * Optional synchronous guard evaluated before {@link Open}. Return `false` to skip this
   * opener cleanly without performing async lookups.
   */
  public CanOpen?(
    entityName: string,
    compositeKey: CompositeKey,
    options?: NavigationOptions
  ): boolean;

  /**
   * Open the given entity record inside its owning application surface.
   *
   * @returns `true` if the opener handled navigation; `false` to fall back to the next
   *          lower-priority opener or the standard Entity Form.
   */
  public abstract Open(
    navigationService: NavigationService,
    entityName: string,
    compositeKey: CompositeKey,
    options?: NavigationOptions
  ): Promise<boolean> | boolean;
}

/**
 * Returns all registered {@link BaseEntityRecordOpener} class registrations for `entityName`,
 * ordered by descending `Priority` with later registrations breaking equal-priority ties
 * (matching `ClassFactory.GetRegistration` precedence).
 */
export function GetOrderedEntityRecordOpeners(entityName: string): ClassRegistration[] {
  const trimmed = entityName?.trim();
  if (!trimmed) {
    return [];
  }
  let classFactory: typeof MJGlobal.Instance.ClassFactory | undefined;
  try {
    classFactory = MJGlobal.Instance?.ClassFactory;
  } catch {
    return [];
  }
  if (!classFactory || typeof classFactory.GetAllRegistrations !== 'function') {
    return [];
  }
  const registrations = classFactory.GetAllRegistrations(BaseEntityRecordOpener, trimmed);
  if (!registrations || registrations.length === 0) {
    return [];
  }
  return registrations
    .map((registration, index) => ({ registration, index }))
    .sort((a, b) => (b.registration.Priority - a.registration.Priority) || (b.index - a.index))
    .map(entry => entry.registration);
}

function getLazyOpenerRegistry(): LazyOpenerRegistryLookup | undefined {
  return (globalThis as { __mj_lazy_registry__?: LazyOpenerRegistryLookup }).__mj_lazy_registry__;
}

/**
 * Synchronously checks whether a lazy-loaded chunk is registered for `BaseEntityRecordOpener::<entityName>`.
 */
export function HasLazyEntityRecordOpener(entityName: string): boolean {
  const trimmed = entityName?.trim();
  if (!trimmed) {
    return false;
  }
  const registry = getLazyOpenerRegistry();
  if (!registry || typeof registry.Has !== 'function') {
    return false;
  }
  return registry.Has(`BaseEntityRecordOpener::${trimmed}`);
}

/**
 * Synchronously checks whether an **unloaded** lazy chunk is registered for
 * `BaseEntityRecordOpener::<entityName>`. Checked even when eager openers already exist
 * so a higher-priority deferred opener is never shadowed by a lower-priority eager opener.
 */
export function HasUnloadedLazyEntityRecordOpener(entityName: string): boolean {
  const trimmed = entityName?.trim();
  if (!trimmed) {
    return false;
  }
  const registry = getLazyOpenerRegistry();
  if (!registry) {
    return false;
  }
  const compoundKey = `BaseEntityRecordOpener::${trimmed}`;
  if (typeof registry.HasUnloaded === 'function') {
    return registry.HasUnloaded(compoundKey);
  }
  if (typeof registry.Has === 'function') {
    return registry.Has(compoundKey);
  }
  return false;
}

/**
 * Loads the lazy chunk registered for `BaseEntityRecordOpener::<entityName>` independently of
 * whether lower-priority eager registrations already exist in `ClassFactory`.
 */
export async function LoadLazyEntityRecordOpener(entityName: string): Promise<boolean> {
  const trimmed = entityName?.trim();
  if (!trimmed) {
    return false;
  }
  const registry = getLazyOpenerRegistry();
  const compoundKey = `BaseEntityRecordOpener::${trimmed}`;
  if (registry && typeof registry.LoadExact === 'function') {
    return registry.LoadExact(compoundKey);
  }
  const reg = await MJGlobal.Instance?.ClassFactory?.GetRegistrationAsync?.(BaseEntityRecordOpener, trimmed);
  return reg != null;
}
