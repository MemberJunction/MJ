/**
 * @module registry/pre-save-hook-registration
 *
 * Puts every Predictive Studio `PreSave` guard behind one data hook. MJ awaits each registered `PreSave` hook on every
 * save in the process, whatever the entity, so a hook per guard delays every save — a prompt run's INSERT among them,
 * long enough for the run's completion to land while that INSERT is in flight and leave the run unpriced. The one
 * dispatcher answers a save of an entity no guard watches synchronously (`true`, no Promise), and otherwise runs the
 * saved entity's guards in registration order, returning the first refusal.
 *
 * The dispatcher is marked with a global symbol (`Symbol.for`, the same symbol in every copy of this module) and holds
 * the guard table, so a second copy of the Engine loaded into the same process (a bundler split, two resolved installs)
 * finds the first copy's dispatcher and table and adds no hook of its own. Each guard is marked with its own symbol, so
 * registration stays once per guard; each guard's `Register()` also keeps a module-level flag.
 */
import { GetDataHooks, RegisterDataHook, type BaseEntity, type PreDeleteHook, type PreSaveHook, type UserInfo } from '@memberjunction/core';

/** One registered guard: its mark, the entities it watches, and its body. */
interface PreSaveGuard {
  readonly Mark: symbol;
  readonly EntityNames: ReadonlySet<string>;
  readonly Hook: PreSaveHook;
}

/** The dispatcher data hook, carrying the guard table every copy of the module shares. */
type PreSaveDispatcher = PreSaveHook & { [GUARD_TABLE]: PreSaveGuard[] };

/** The key of the dispatcher's guard table (a global symbol, shared by every copy of this module). */
const GUARD_TABLE: unique symbol = Symbol.for('@memberjunction/predictive-studio:pre-save-guard-table') as typeof GUARD_TABLE;

/** Registers marked `PreSave` (and `PreDelete`) hooks once per process. */
export class PreSaveHookRegistration {
  /** The global mark of the one dispatcher data hook. */
  public static readonly DispatcherMark: symbol = Symbol.for('@memberjunction/predictive-studio:pre-save-dispatcher');

  /** True when a guard carrying `mark` is registered (by any copy of the module). */
  public static IsRegistered(mark: symbol): boolean {
    return PreSaveHookRegistration.HooksMarked(mark).length > 0;
  }

  /** The registered guard bodies that carry `mark`. */
  public static HooksMarked(mark: symbol): readonly PreSaveHook[] {
    return PreSaveHookRegistration.guards().filter((g) => g.Mark === mark).map((g) => g.Hook);
  }

  /** The marks of every registered guard. */
  public static RegisteredMarks(): readonly symbol[] {
    return PreSaveHookRegistration.guards().map((g) => g.Mark);
  }

  /**
   * Registers `hook` as the guard marked `mark` for saves of `entityNames`, unless a guard carrying `mark` is registered
   * already. The first guard registers the dispatcher data hook; later guards join its table.
   *
   * @returns true when this call registered `hook`; false when a guard with that mark was already there
   */
  public static RegisterOnce(mark: symbol, hook: PreSaveHook, entityNames: readonly string[]): boolean {
    if (PreSaveHookRegistration.IsRegistered(mark)) return false;
    PreSaveHookRegistration.dispatcher(true)?.[GUARD_TABLE].push({ Mark: mark, EntityNames: new Set(entityNames), Hook: hook });
    return true;
  }

  /**
   * Removes every guard carrying `mark`, and the dispatcher data hook once no guard is left (in place, from the slot
   * `GetDataHooks('PreSave')` returns: MJCore has no per-hook removal, and `ClearAllDataHooks` would drop every other hook
   * too). For a process that must behave as a browser-only client — one that does not load the Engine — so a save it
   * makes is checked by the server alone. Nothing in production calls it.
   *
   * @returns true when at least one guard was removed
   */
  public static Unregister(mark: symbol): boolean {
    const found = PreSaveHookRegistration.dispatcher(false);
    if (!found) return false;
    const table = found[GUARD_TABLE];
    const before = table.length;
    for (let i = table.length - 1; i >= 0; i--) if (table[i].Mark === mark) table.splice(i, 1);
    if (table.length === 0) PreSaveHookRegistration.removeDispatcher();
    return table.length < before;
  }

  /** The guard table, empty when no dispatcher is registered. */
  private static guards(): readonly PreSaveGuard[] {
    return PreSaveHookRegistration.dispatcher(false)?.[GUARD_TABLE] ?? [];
  }

  /** The registered dispatcher; with `create`, registers one when none is. */
  private static dispatcher(create: boolean): PreSaveDispatcher | null {
    const found = GetDataHooks<PreSaveHook>('PreSave').find((h) => Object.prototype.hasOwnProperty.call(h, PreSaveHookRegistration.DispatcherMark));
    if (found) return found as PreSaveDispatcher;
    if (!create) return null;
    const table: PreSaveGuard[] = [];
    const hook: PreSaveHook = (entity, contextUser) => PreSaveHookRegistration.dispatch(table, entity, contextUser);
    Object.defineProperty(hook, PreSaveHookRegistration.DispatcherMark, { value: true, enumerable: false });
    Object.defineProperty(hook, GUARD_TABLE, { value: table, enumerable: false });
    RegisterDataHook('PreSave', hook);
    return hook as PreSaveDispatcher;
  }

  /**
   * The dispatcher's body: `true` at once for an unwatched entity, else the saved entity's guards in order. It stays
   * synchronous while each guard answers synchronously (a guard that has nothing to check returns plain `true`), and
   * awaits only from the first guard that returns a Promise.
   */
  private static dispatch(table: readonly PreSaveGuard[], entity: BaseEntity, contextUser: UserInfo | undefined): boolean | string | Promise<boolean | string> {
    const name = entity.EntityInfo?.Name;
    const guards = name ? table.filter((g) => g.EntityNames.has(name)) : [];
    for (let i = 0; i < guards.length; i++) {
      const result = guards[i].Hook(entity, contextUser);
      if (result instanceof Promise) return PreSaveHookRegistration.runGuards(result, guards.slice(i + 1), entity, contextUser);
      if (result !== true) return result;
    }
    return true;
  }

  /** Awaits `pending` (a guard's answer), then runs the remaining `guards` in order; the first refusal decides. */
  private static async runGuards(pending: Promise<boolean | string>, guards: readonly PreSaveGuard[], entity: BaseEntity, contextUser: UserInfo | undefined): Promise<boolean | string> {
    const first = await pending;
    if (first !== true) return first;
    for (const guard of guards) {
      const result = await guard.Hook(entity, contextUser);
      if (result !== true) return result;
    }
    return true;
  }

  /** Removes the dispatcher data hook, in place. */
  private static removeDispatcher(): void {
    const hooks = GetDataHooks<PreSaveHook>('PreSave');
    for (let i = hooks.length - 1; i >= 0; i--) {
      if (Object.prototype.hasOwnProperty.call(hooks[i], PreSaveHookRegistration.DispatcherMark)) hooks.splice(i, 1);
    }
  }

  /** The registered `PreDelete` hooks that carry `mark`. */
  public static PreDeleteHooksMarked(mark: symbol): readonly PreDeleteHook[] {
    return GetDataHooks<PreDeleteHook>('PreDelete').filter((h) => Object.prototype.hasOwnProperty.call(h, mark));
  }

  /**
   * Marks `hook` with `mark` and registers it as a `PreDelete` hook, unless a hook carrying `mark` is registered already
   * (the `PreDelete` counterpart of {@link RegisterOnce}).
   *
   * @returns true when this call registered `hook`; false when a marked hook was already there
   */
  public static RegisterPreDeleteOnce(mark: symbol, hook: PreDeleteHook): boolean {
    if (PreSaveHookRegistration.PreDeleteHooksMarked(mark).length > 0) return false;
    Object.defineProperty(hook, mark, { value: true, enumerable: false });
    RegisterDataHook('PreDelete', hook);
    return true;
  }

  /**
   * Removes every registered `PreDelete` hook carrying `mark`, in place (the `PreDelete` counterpart of
   * {@link Unregister}). Nothing in production calls it.
   *
   * @returns true when at least one marked hook was removed
   */
  public static UnregisterPreDelete(mark: symbol): boolean {
    const hooks = GetDataHooks<PreDeleteHook>('PreDelete');
    let removed = false;
    for (let i = hooks.length - 1; i >= 0; i--) {
      if (Object.prototype.hasOwnProperty.call(hooks[i], mark)) {
        hooks.splice(i, 1);
        removed = true;
      }
    }
    return removed;
  }
}
