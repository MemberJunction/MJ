/*******************************************************************************************************
 * MJ Global Class Factory handles both the registration and instantiation of any class that we need to create across any MJ Project
 * 
 * The idea is to have a global place where we can register a subclass for a given base class and then call a simple class factory method to 
 * instantiate whatever class we need. This allows any module at any time to register their new class for a given base class as a sub-class 
 * and we will dynamically instantiate that sub-class from that point forward
 ******************************************************************************************************/

import {
    AreClassesRelated,
    AreClassNamesMangled,
    ClassNameIdentifiesClass,
    GetClassIdentityKey,
    GetClassName,
    GetRootClass,
} from './ClassUtils';
import {
    GetClassNameStampVersion,
    MarkConstructorIndexed,
    RegisterMangleProbe,
} from './classIdentityInternal';
import { ClassRequiresSubclass } from './RequiresSubclass';
import { ClassIsOptionalKeyedSpecialization } from './OptionalKeyedSpecialization';

/**
 * Data structure to track the class registrations
 */
export class ClassRegistration {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    BaseClass: any; // The TYPE of the base class, NOT an instance of the base class
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    SubClass: any; // The TYPE of the sub-class, NOT an instance of the sub-class
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    RootClass: any; // The TYPE of the root class, NOT an instance of the root class. This is used to determine if the baseClass is a root class or not
    Key: string | null = null; // used to identify a special attribute that we use to determine if this is the right sub-class. For example, in the case of BaseEntity and Entity object subclasses we'll have a LOT of entries
                // in the registration list, so we'll use the key to identify which sub-class to use for a given entity
    Priority: number = 0; // if there are multiple entries for a given combination of baseClass and subClass and key, we will use the priority to determine which one to use. The higher the number, the higher the priority
    /**
     * Optional structured metadata. Useful when callers want to attach
     * filterable/sortable attributes to a registration without polluting the
     * Key string (e.g. form-panel slots: { entity, slot, sortKey }).
     *
     * Pair with `ClassFactory.GetAllRegistrationsByMetadata()` /
     * `GetAllRegistrationsByKeyPrefix()` / `GetAllRegistrationsByKeyPattern()`
     * to discover registrations beyond exact-key matching.
     */
    Metadata?: Record<string, unknown>;
}
 

/**
 * The outcome of a {@link ClassFactory.TryCreateInstance} call — an EXPLICIT resolution result
 * so callers can distinguish "a registered subclass was found and instantiated" from "no
 * registration matched the key and we fell back to the anchor base class".
 *
 * ## Why this type exists
 * {@link ClassFactory.CreateInstance} has NEVER returned `null` for an unregistered key — it
 * falls back to `new BaseClass(...)`. Call sites written as `const x = CreateInstance(Base, key);
 * if (x) { use it } else { error }` therefore have a DEAD else-branch and silently install a
 * hollow base-class object. That failure mode is invisible until something calls a method the
 * base does not implement. `TryCreateInstance` makes the distinction explicit and checkable.
 */
export type ClassResolutionResult<T> = {
    /**
     * `true` only when a REGISTERED subclass matched the requested key. `false` means the key did
     * not resolve — check {@link Instance} to see whether a base-class fallback was produced.
     */
    Resolved: boolean;
    /**
     * The instance to use, or `null`.
     *
     * - `Resolved: true` → the registered subclass instance.
     * - `Resolved: false` and the anchor base is marked `@RequiresSubclass()` → `null`
     *   (the base cannot function standalone, so no fallback is produced).
     * - `Resolved: false` and no marker → the base-class fallback instance. This is a legitimate,
     *   long-standing pattern (e.g. `BaseEntity`, which is fully functional standalone).
     */
    Instance: T | null;
    /** Human-readable explanation, present whenever `Resolved` is `false`. */
    Reason?: string;
};

/**
 * Shape of a base class that opts in to the "I cannot be instantiated standalone" contract.
 *
 * TypeScript's `abstract` keyword is ERASED at runtime — there is no marker property, and plain
 * JS will happily `new` an abstract class — so abstractness cannot be introspected. Bases that
 * genuinely cannot function without a subclass therefore declare this static marker explicitly.
 */
// NOTE: resolved via ClassRequiresSubclass(), which performs an OWN-property check. A plain
// `cls.RequiresSubclass` read walks the constructor prototype chain, so every SUBCLASS of a
// marked base would also report true — and resolving against a concrete subclass would then
// wrongly throw. See RequiresSubclass.ts.

/**
 * ClassFactory is used to register and create instances of classes. It is a singleton class that can be used to register a sub-class for a given base class and key. Do NOT directly attempt to instantiate this class,
 * instead use the static Instance property of the MJGlobal class to get the instance of the ClassFactory for your application.
 */
export class ClassFactory {
    private _registrations: ClassRegistration[] = [];
    /** Registrations indexed by `GetClassIdentityKey(baseClass)` for fast per-base queries. */
    private _byBaseClass = new Map<string, ClassRegistration[]>();
    /** Registrations indexed by `${GetClassIdentityKey(baseClass)}|${normalizedKey}` for O(1) keyed lookups. */
    private _byBaseAndKey = new Map<string, ClassRegistration[]>();
    /** Registrations indexed by `GetClassIdentityKey(rootClass)` for hierarchy queries. */
    private _byRootClass = new Map<string, ClassRegistration[]>();
    private _indexedRegistrationsRef: ClassRegistration[] | null = null;
    private _indexedRegistrationsLength: number = 0;
    private _indexedStampVersion: number = -1;
    private _indexedMangledState: boolean = false;

    /** Per-base fallback-warning counter, backing the volume cap in reportResolutionFailure. */
    private _fallbackCountByBase = new Map<string, number>();
    /** Fallback warnings emitted per base class before summarising and going quiet. */
    private static readonly MAX_FALLBACK_REPORTS_PER_BASE = 3;

    /**
     * Memoized results of {@link GetRegistration}, keyed by `baseClassName|normalizedKey`.
     * GetRegistration is on extremely hot paths (every `CreateInstance`, including one call
     * per entity field during hydration) and otherwise re-`filter()`s the entire global
     * registration list on every call. The map is fully cleared whenever a new registration
     * is added (see {@link Register}) so it can never serve a stale result — registrations are
     * almost always all added at startup, so in practice the cache is built once and reused.
     * A `null` value is a cached "no registration found" (still a valid, useful memo).
     */
    private _registrationCache: Map<string, ClassRegistration | null> = new Map();
    /**
     * Secondary fast-path memo keyed directly by `(baseClass, rawKey)` so hot-path
     * `GetRegistration` / `CreateInstance` hits avoid computing `GetClassIdentityKey`,
     * trimming/lowercasing `key`, and allocating a combined `${baseKey}|${key}` string.
     * Replaced whenever registrations are added or indexes are rebuilt.
     */
    private _registrationCacheByCtor: WeakMap<object, Map<string | null | undefined, ClassRegistration | null>> = new WeakMap();

    /**
     * Registered lazy loader callbacks. When `GetRegistrationAsync` or `CreateInstanceAsync`
     * cannot find a registration synchronously, these loaders are called in order until one
     * succeeds (returns `true`). This allows multiple consumers/layers to register their own
     * lazy loading strategies (e.g., Angular chunk loading, server-side dynamic imports).
     *
     * Each loader receives the base class name and key, and should return `true` if it
     * successfully loaded the module containing the requested class registration.
     */
    private _lazyLoaders: ((baseClassName: string, key: string) => Promise<boolean>)[] = [];

    /**
     * `baseClassName|normalizedKey` pairs whose base-class-fallback diagnostic has already been
     * emitted, so a hot-path resolution failure logs once instead of on every call.
     */
    private _reportedResolutionFailures: Set<string> = new Set();

    /**
     * `baseClassName|key|subClassName` triples whose duplicate-copy warning has already been
     * emitted, so a package installed in several physical copies warns once rather than per copy.
     */
    private _reportedDuplicateCopies: Set<string> = new Set();

    /**
     * Registers a lazy loader callback that will be called when a class registration cannot
     * be found synchronously. Multiple loaders can be registered and will be called in order
     * until one succeeds.
     *
     * @param loader A function that receives (baseClassName, key) and returns a Promise<boolean>
     *               indicating whether it successfully loaded the module containing the registration.
     */
    public RegisterLazyLoader(loader: (baseClassName: string, key: string) => Promise<boolean>): void {
        this._lazyLoaders.push(loader);
    }

    /**
     * Attempts to lazy-load a missing registration by calling registered lazy loaders in order.
     * Returns true if any loader successfully loaded the requested class.
     */
    private async tryLazyLoad(baseClass: unknown, key: string): Promise<boolean> {
        const baseClassName = GetClassName(baseClass);
        for (const loader of this._lazyLoaders) {
            const loaded = await loader(baseClassName, key);
            if (loaded) {
                return true;
            }
        }
        return false;
    }

    /**
     * Async version of GetRegistration that supports lazy loading. If no registration is found
     * synchronously and lazy loaders are registered, attempts to load the missing module before
     * retrying the lookup.
     *
     * @param baseClass The base class to look up
     * @param key Optional key to differentiate registrations
     * @returns The matching ClassRegistration, or null if not found even after lazy loading
     */
    public async GetRegistrationAsync(baseClass: unknown, key?: string | null): Promise<ClassRegistration | null> {
        let reg = this.GetRegistration(baseClass, key);
        if (!reg && key && this._lazyLoaders.length > 0) {
            const loaded = await this.tryLazyLoad(baseClass, key);
            if (loaded) {
                reg = this.GetRegistration(baseClass, key);
            }
        }
        return reg;
    }

    /**
     * Async version of CreateInstance that supports lazy loading. If no registration is found
     * synchronously and lazy loaders are registered, attempts to load the missing module before
     * retrying and creating the instance.
     *
     * Falls back to instantiating the base class directly if no registration is found even
     * after lazy loading (same behavior as the sync CreateInstance) — including throwing when the
     * anchor base is marked `@RequiresSubclass()`.
     */
    public async CreateInstanceAsync<T>(baseClass: unknown, key: string | null = null, ...params: unknown[]): Promise<T | null> {
        if (!baseClass) {
            return null;
        }

        const reg = await this.GetRegistrationAsync(baseClass, key);
        const result = this.resolveAndInstantiate<T>(baseClass, reg, key, params);
        if (!result.Resolved && result.Instance === null) {
            throw new Error(result.Reason);
        }
        return result.Instance;
    }

    /**
     * Explicit-result, lazy-loading-aware sibling of {@link TryCreateInstance}. Never throws for
     * an unresolved key.
     */
    public async TryCreateInstanceAsync<T>(baseClass: unknown, key: string | null = null, ...params: unknown[]): Promise<ClassResolutionResult<T>> {
        if (!baseClass) {
            return { Resolved: false, Instance: null, Reason: 'ClassFactory: no base class was provided.' };
        }
        const reg = await this.GetRegistrationAsync(baseClass, key);
        return this.resolveAndInstantiate<T>(baseClass, reg, key, params);
    }

    /**
     * Use this method or the @RegisterClass decorator to register a sub-class for a given base class.
     * @param baseClass A reference to the base class you are registering a sub-class for
     * @param subClass A reference to the sub-class you are registering
     * @param key A key can be used to differentiate registrations for the same base class/sub-class combination. For example, in the case of BaseEntity and Entity object subclasses we'll have a LOT of entries and we want to get the highest priority registered sub-class for a specific key. In that case, the key is the entity name, but the key can be any value you want to use to differentiate registrations.
     * @param priority Higher priority registrations will be used over lower priority registrations. If there are multiple registrations for a given base class/sub-class/key combination, the one with the highest priority will be used. If there are multiple registrations with the same priority, the last one registered will be used. Finally, if you do NOT provide this setting, the order of registrations will increment the priority automatically so dependency injection will typically care care of this. That is, in order for Class B, a subclass of Class A, to be registered properly, Class A code has to already have been loaded and therefore Class A's RegisterClass decorator was run. In that scenario, if neither Class A or B has a priority setting, Class A would be 1 and Class B would be 2 automatically. For this reason, you only need to explicitly set priority if you want to do something atypical as this mechanism normally will solve for setting the priority correctly based on the furthest descendant class that is registered.
     * @param skipNullKeyWarning If true, will not print a warning if the key is null or undefined. This is useful for cases where you know that the key is not needed and you don't want to see the warning in the console.
     * @param autoRegisterWithRootClass If true, will automatically register the subclass with the root class of the baseClass hierarchy. This ensures proper priority ordering when multiple subclasses are registered in a hierarchy. Defaults to false to preserve the original registration contract where classes are stored under the baseClass you specify.
     */
    public Register(baseClass: unknown, subClass: unknown, key: string | null = null, priority: number = 0, skipNullKeyWarning: boolean = false, autoRegisterWithRootClass: boolean = false, metadata?: Record<string, unknown>): void {
        if (baseClass && subClass) {
            const baseClassName = GetClassName(baseClass);
            const subClassName = GetClassName(subClass);

            if (key === undefined || key === null && !skipNullKeyWarning) {
                console.warn(`ClassFactory.GetAllRegistrations: Registration for base class ${baseClassName} has no key set. This is not recommended and may lead to unintended behavior when trying to match registrations. Please set a key for this registration.`)
            }

            // Get the root class for this registration
            const rootClass = GetRootClass(baseClass);
            const rootClassName = GetClassName(rootClass);

            // Determine which class to actually register against
            const effectiveBaseClass = autoRegisterWithRootClass ? rootClass : baseClass;
            const effectiveBaseClassName = GetClassName(effectiveBaseClass);

            // Log if we're auto-registering with root class
            if (autoRegisterWithRootClass && effectiveBaseClass !== baseClass) {
                console.info(`ClassFactory.Register: Auto-registering ${subClassName} with root class ${rootClassName} instead of ${baseClassName}`);
            }

            // get all of the existing registrations for the effective base class and key
            const registrations = this.GetAllRegistrations(effectiveBaseClass, key);

            if (priority > 0) {
                // validate to make sure that the combination of base class and key for the provided priority # is not already registered, if it is, then print a warning
                const existing = registrations.filter(r => r.Priority === priority);
                if (existing && existing.length > 0) {
                    console.warn(`*** ClassFactory.Register: Registering class ${subClassName} for base class ${effectiveBaseClassName} and key/priority ${key}/${priority}. ${existing.length} registrations already exist for that combination. While this is allowed it is not desired and when matching class requests occur, we will simply use the LAST registration we happen to have which can lead to unintended behavior. ***`);
                }
            }
            else if (priority === 0 || priority === null || priority === undefined) {
                // A second physical copy of a package re-runs its module-level registrations. Without
                // this check the copy takes highest priority + 1 and can outrank a real subclass that
                // registered between the two copies. Skip it instead, so the earlier resolution stands.
                if (this.isDuplicateCopy(registrations, subClass, subClassName)) {
                    this.warnDuplicateCopyOnce(subClass, subClassName, effectiveBaseClass, effectiveBaseClassName, key);
                    return;
                }

                // when priority is not provided or is zero, which is logically the same, check to see what the highest earlier registration was and increment by 1
                // this automatically makes the most recent registration higher, IF IT DIDN'T ALREADY have a priority explicitly set
                let highestPriority = 0;
                for (let i = 0; i < registrations.length; i++) {
                    if (registrations[i].Priority > highestPriority)
                        highestPriority = registrations[i].Priority;
                }

                // The auto-increment above makes this registration outrank every earlier one for the
                // same base class + key. That is exactly right for an inheritance chain (a subclass
                // loading after its parent SHOULD win — that is the documented contract on `priority`),
                // but it is silent when the earlier registration is an UNRELATED class: two
                // independently-installed Open Apps registering the same key clobber each other with
                // no diagnostic anywhere, and the loser is simply never resolved. The `priority > 0`
                // branch above already warns for explicit priorities; the decorator passes 0, so in
                // practice nothing ever warned. Warn on precisely the unrelated case so a hierarchy
                // override — the overwhelmingly common path — stays quiet.
                this.warnOnUnrelatedRegistrations(registrations, subClass, subClassName, effectiveBaseClassName, key);

                // now set the priority to one higher than the highest priority we found
                priority = highestPriority + 1;
            }

            // this combination of baseclass/key/priority is NOT already registered.
            const reg = new ClassRegistration();
            reg.BaseClass = effectiveBaseClass;
            reg.SubClass = subClass;
            reg.RootClass = rootClass;
            reg.Key = key;
            reg.Priority = priority;
            if (metadata !== undefined) reg.Metadata = metadata;

            this.ensureIndexes();
            this._registrations.push(reg);
            this.indexRegistration(reg);
            this._indexedRegistrationsRef = this._registrations;
            this._indexedRegistrationsLength = this._registrations.length;

            // Invalidate the GetRegistration memos — a new registration may change the
            // highest-priority winner for any (baseClass, key) bucket.
            this._registrationCache.clear();
            this._registrationCacheByCtor = new WeakMap();
            // A new registration may resolve a key that previously fell back, so allow the
            // diagnostic to be emitted again if it fails a second time.
            this._reportedResolutionFailures.clear();
        }
    }

    /**
     * Rebuilds the secondary lookup maps if `_registrations` was reassigned or mutated
     * directly (as several unit test suites do in `afterEach` cleanup), if a class was stamped
     * after earlier registrations were indexed, or if mangled-name detection state changed.
     */
    private ensureIndexes(): void {
        const isMangled = AreClassNamesMangled();
        const stampVersion = GetClassNameStampVersion();
        if (
            this._indexedRegistrationsRef === this._registrations &&
            this._indexedRegistrationsLength === this._registrations.length &&
            this._indexedStampVersion === stampVersion &&
            this._indexedMangledState === isMangled
        ) {
            return;
        }
        this._byBaseClass.clear();
        this._byBaseAndKey.clear();
        this._byRootClass.clear();
        this._registrationCache.clear();
        this._registrationCacheByCtor = new WeakMap();
        for (let i = 0; i < this._registrations.length; i++) {
            this.indexRegistration(this._registrations[i]);
        }
        this._indexedRegistrationsRef = this._registrations;
        this._indexedRegistrationsLength = this._registrations.length;
        this._indexedStampVersion = stampVersion;
        this._indexedMangledState = isMangled;
    }

    private indexRegistration(reg: ClassRegistration): void {
        const effectiveBaseClassKey = reg.BaseClass ? GetClassIdentityKey(reg.BaseClass) : undefined;
        if (effectiveBaseClassKey) {
            MarkConstructorIndexed(reg.BaseClass);
            let baseBucket = this._byBaseClass.get(effectiveBaseClassKey);
            if (!baseBucket) {
                baseBucket = [];
                this._byBaseClass.set(effectiveBaseClassKey, baseBucket);
            }
            baseBucket.push(reg);

            if (reg.Key !== undefined && reg.Key !== null) {
                const baseKey = `${effectiveBaseClassKey}|${reg.Key.trim().toLowerCase()}`;
                let keyBucket = this._byBaseAndKey.get(baseKey);
                if (!keyBucket) {
                    keyBucket = [];
                    this._byBaseAndKey.set(baseKey, keyBucket);
                }
                keyBucket.push(reg);
            }
        }

        const rootClassKey = reg.RootClass ? GetClassIdentityKey(reg.RootClass) : undefined;
        if (rootClassKey) {
            MarkConstructorIndexed(reg.RootClass);
            let rootBucket = this._byRootClass.get(rootClassKey);
            if (!rootBucket) {
                rootBucket = [];
                this._byRootClass.set(rootClassKey, rootBucket);
            }
            rootBucket.push(reg);
        }
    }

    /**
     * True when `subClass` is a second physical copy of a class that is already registered for
     * this base class + key: a distinct constructor with the same name and the same source text.
     *
     * A class whose parent has its own name (`class X extends X`) is an override of that parent,
     * not a copy, even when its source matches an earlier registration, so it is never treated as
     * a duplicate. Name alone cannot tell a copy from a different class that happens to share the
     * name; the identical source is what separates them.
     *
     * Under production minification, unstamped classes carry arbitrary short names like `e` or `t`
     * and unrelated classes in different chunks can share byte-identical minified source while
     * closing over different imports; name+source deduplication is disabled for unstamped mangled
     * classes so distinct registrations are never silently dropped.
     */
    private isDuplicateCopy(registrations: ClassRegistration[], subClass: unknown, subClassName: string): boolean {
        if (typeof subClass !== 'function') {
            return false;
        }
        if (!ClassNameIdentifiesClass(subClass)) {
            return false;
        }
        const parent: unknown = Object.getPrototypeOf(subClass);
        if (typeof parent === 'function' && GetClassName(parent) === subClassName) {
            return false;
        }
        const source = Function.prototype.toString.call(subClass);
        return registrations.some(r =>
            r.SubClass !== subClass &&
            typeof r.SubClass === 'function' &&
            ClassNameIdentifiesClass(r.SubClass) &&
            GetClassName(r.SubClass) === subClassName &&
            Function.prototype.toString.call(r.SubClass) === source
        );
    }

    /**
     * Warns, once per base class + key + class, that a second copy of a registration was ignored.
     */
    private warnDuplicateCopyOnce(
        subClass: unknown,
        subClassName: string,
        effectiveBaseClass: unknown,
        effectiveBaseClassName: string,
        key: string | null
    ): void {
        const reportKey = `${GetClassIdentityKey(effectiveBaseClass)}|${key ?? ''}|${GetClassIdentityKey(subClass)}`;
        if (this._reportedDuplicateCopies.has(reportKey)) {
            return;
        }
        this._reportedDuplicateCopies.add(reportKey);
        console.warn(
            `*** ClassFactory.Register: ignored a second copy of ${subClassName} for base class ${effectiveBaseClassName} ` +
            `with key '${key}'. Its source is identical to a class already registered under that name, which means the ` +
            `package that defines it is installed more than once (for example, nested by peer-dependency resolution). ` +
            `The first registration is kept, so any subclass registered after it still wins. Deduplicate the package ` +
            `to remove this warning. ***`
        );
    }

    /**
     * Emits a single warning when an incoming registration collides with one or more EXISTING
     * registrations for the same base class + key that are **not in its inheritance chain**.
     *
     * Relatedness is compared by class name (see {@link AreClassesRelated}) for the same reason
     * {@link GetAllRegistrations} matches on name: the same class loaded through two module paths
     * is two distinct constructor objects, and identity comparison would report that duplicate as
     * a collision.
     *
     * Diagnostic only — the registration still proceeds, so this cannot change resolution for any
     * existing consumer.
     */
    private warnOnUnrelatedRegistrations(
        registrations: ClassRegistration[],
        subClass: unknown,
        subClassName: string,
        effectiveBaseClassName: string,
        key: string | null
    ): void {
        const unrelated = registrations.filter(r => !AreClassesRelated(r.SubClass, subClass));
        if (unrelated.length === 0) {
            return;
        }
        const names = unrelated.map(r => r.SubClass ? GetClassName(r.SubClass) : 'Anonymous').join(', ');
        console.warn(
            `*** ClassFactory.Register: ${subClassName} is registering for base class ${effectiveBaseClassName} ` +
            `with key '${key}', which is already registered by unrelated class(es): ${names}. These are not in the ` +
            `same inheritance chain, so this is a COLLISION rather than a subclass override — ${subClassName} wins ` +
            `only by virtue of registering last, and ${names} will never be resolved for this key. Give one of them ` +
            `a distinct key, or set an explicit priority if one really is meant to supersede the other. ***`
        );
    }

    /**
     * Creates an instance of the class registered for the given base class and key.
     *
     * If no registration is found, falls back to instantiating the base class itself — a
     * long-standing, deliberate behavior that legitimate consumers (notably `BaseEntity`) rely on.
     * **This method therefore does NOT return `null` for an unregistered key**, so `if (instance)`
     * is not a valid resolution-failure test. Use {@link TryCreateInstance} when you need to know
     * whether the key actually resolved.
     *
     * @throws when the key does not resolve AND the anchor base class declares
     *         `@RequiresSubclass()` (i.e. it cannot function standalone). Bases without
     *         that marker keep the historical fallback behavior and only emit a structured warning.
     */
    public CreateInstance<T>(baseClass: unknown, key: string | null = null, ...params: unknown[]): T | null {
        const result = this.resolveAndInstantiate<T>(baseClass, this.GetRegistration(baseClass, key), key, params);
        if (!result.Resolved && result.Instance === null && baseClass) {
            // The base explicitly cannot stand alone — fail LOUD rather than handing back a hollow object.
            throw new Error(result.Reason);
        }
        return result.Instance;
    }

    /**
     * Explicit-result sibling of {@link CreateInstance}. Never throws for an unresolved key —
     * returns a {@link ClassResolutionResult} so the caller can branch on `Resolved`.
     *
     * ```typescript
     * const res = MJGlobal.Instance.ClassFactory.TryCreateInstance<MyProvider>(MyProviderBase, key);
     * if (!res.Resolved || !res.Instance) {
     *     LogError(`provider '${key}' did not resolve: ${res.Reason}`);
     *     return; // skip — do NOT install a hollow base instance
     * }
     * use(res.Instance);
     * ```
     */
    public TryCreateInstance<T>(baseClass: unknown, key: string | null = null, ...params: unknown[]): ClassResolutionResult<T> {
        return this.resolveAndInstantiate<T>(baseClass, this.GetRegistration(baseClass, key), key, params);
    }

    /**
     * Single shared resolution path behind `CreateInstance`, `TryCreateInstance`, and
     * `CreateInstanceAsync` — so the sync and async surfaces (and the throwing and non-throwing
     * surfaces) can never drift apart in how they treat a fallback.
     */
    private resolveAndInstantiate<T>(
        baseClass: unknown,
        reg: ClassRegistration | null,
        key: string | null,
        params: unknown[]
    ): ClassResolutionResult<T> {
        if (!baseClass) {
            return { Resolved: false, Instance: null, Reason: 'ClassFactory: no base class was provided.' };
        }

        if (reg) {
            const SubClassConstructor = reg.SubClass as new (...args: unknown[]) => T;
            return { Resolved: true, Instance: new SubClassConstructor(...params) };
        }

        // ── Fallback path: the requested key did not resolve to any registered subclass. ──
        const requiresSubclass = ClassRequiresSubclass(baseClass);
        // Built LAZILY, and memoised for the consumers below.
        //
        // describeResolutionFailure scans every registration in the process (GetAllRegistrations is
        // an unmemoised filter over _registrations), then maps/dedupes/sorts/joins the result into a
        // multi-KB string. That is affordable for a real failure and ruinous here, because this
        // fallback path is DESIGNED to be hit: an '@OptionalKeyedSpecialization' base probes
        // '<Entity>.<Field>' once per field of every entity, and neither of the two consumers below
        // ends up reading the string on that path — the gate at the end of this block skips
        // reporting, and CreateInstance never reads Reason when an instance was produced.
        // reportResolutionFailure ALSO returns early (volume cap, then per-base+key dedup) before it
        // formats anything, so passing an already-built string wasted the work even when reporting.
        let describedReason: string | undefined;
        const reason = (): string =>
            (describedReason ??= this.describeResolutionFailure(baseClass, key, requiresSubclass));

        // Only REPORT when the caller actually asked for something specific.
        //
        // A null/empty key means "give me the default implementation for this base" — landing on
        // the base is the INTENDED outcome, not a failed lookup, so warning about it is a false
        // positive. This fired on every `CreateInstance(LoggerBase, null)` and made the
        // instrumentation noisy enough to obscure real resolution failures during a full repo
        // build, which is the opposite of what it was added for.
        //
        // A marker-bearing base is always reported: there, landing on the base IS an error
        // regardless of whether a key was supplied.
        const keyWasSupplied = key !== null && key !== undefined && String(key).trim().length > 0;
        // A base marked '@OptionalKeyedSpecialization()' declares the opposite contract for keyed
        // lookups: the key is a "specialize if registered" PROBE and landing on the base is the
        // designed common case (EntityField hydration probes '<Entity>.<Field>' for every field of
        // every entity). Reporting there is a false positive by construction, so such bases are
        // exempt. Marker-bearing (@RequiresSubclass) bases are never exempt — fallback is a hard
        // error there regardless.
        const fallbackIsDesigned = !requiresSubclass && ClassIsOptionalKeyedSpecialization(baseClass);
        if ((keyWasSupplied && !fallbackIsDesigned) || requiresSubclass) {
            this.reportResolutionFailure(baseClass, key, requiresSubclass, reason);
        }


        if (requiresSubclass) {
            // A hard error: the string is genuinely wanted here (CreateInstance throws it).
            return { Resolved: false, Instance: null, Reason: reason() };
        }

        // No marker — the base is presumed usable standalone (e.g. BaseEntity). Preserve the
        // historical fallback so existing, CORRECT consumers keep working.
        //
        // Reason stays lazy via an enumerable accessor: consumers that read it (see the doc comment
        // on CreateInstance) get the identical string, while the designed-probe path — which
        // produces an instance and never looks — pays nothing. Spread and JSON.stringify still
        // observe it, exactly as before.
        const BaseClassConstructor = baseClass as new (...args: unknown[]) => T;
        return {
            Resolved: false,
            Instance: new BaseClassConstructor(...params),
            get Reason(): string {
                return reason();
            }
        };
    }

    /**
     * Describes a key that has no registration for `baseClass`, listing every key that IS
     * registered for it. Callers that look a class up with `GetRegistration`/`GetRegistrationAsync`
     * and get nothing back can use this to build an error that shows the known keys next to the
     * requested one, so a typo or a missing (uninstalled or tree-shaken) class is visible.
     *
     * @param baseClass - the base class that was looked up
     * @param key - the key that was requested
     * @returns e.g. `ClassFactory: no registration found for base class 'X' with key 'Y'. Registered keys for 'X': 'A', 'B'.`
     */
    public DescribeMissingRegistration(baseClass: unknown, key: string | null | undefined): string {
        const baseClassName = GetClassName(baseClass);
        const known = this.GetAllRegistrations(baseClass)
            .map(r => r.Key)
            .filter((k): k is string => k != null);
        const uniqueKnown = Array.from(new Set(known)).sort();
        const knownText = uniqueKnown.length > 0 ? uniqueKnown.map(k => `'${k}'`).join(', ') : '(none)';

        return (
            `ClassFactory: no registration found for base class '${baseClassName}' with key '${key ?? '(null)'}'. ` +
            `Registered keys for '${baseClassName}': ${knownText}.`
        );
    }

    /**
     * Builds the diagnostic message for a failed key resolution. The registered-key list is the
     * highest-value part: a typo'd or tree-shaken key is immediately obvious next to the keys the
     * factory actually knows about.
     */
    private describeResolutionFailure(baseClass: unknown, key: string | null, requiresSubclass: boolean): string {
        const baseClassName = GetClassName(baseClass);
        return (
            this.DescribeMissingRegistration(baseClass, key) + ' ' +
            `RequiresSubclass=${requiresSubclass}. ` +
            (requiresSubclass
                ? `'${baseClassName}' is marked '@RequiresSubclass()', so it CANNOT be used as a fallback — ` +
                  `no instance was created. Likely causes: a typo in the key, a class that was never imported ` +
                  `(tree-shaken out — check the class-registration manifest), or a missing @RegisterClass decorator.`
                : `Falling back to an instance of '${baseClassName}' itself. If that base cannot function standalone, ` +
                  `apply the '@RequiresSubclass()' decorator to it so this becomes a hard error.`)
        );
    }

    /**
     * Emits the fallback diagnostic exactly once per (baseClass, key) pair — resolution happens on
     * very hot paths (once per entity-field hydration), so an un-deduped log would be a firehose.
     * A captured stack is included so the offending call site is identifiable.
     */
    private reportResolutionFailure(baseClass: unknown, key: string | null, requiresSubclass: boolean, reason: () => string): void {
        // Volume cap, PER BASE CLASS (not per base+key).
        //
        // The existing dedup keys on base+key, which is useless for callers whose key varies per
        // item: every EntityField hydration passes '<entity>.<field>', so a full repo build
        // emitted thousands of distinct warnings and buried the real ones. Suppressing by
        // "base has no registrations" was tried and REVERTED — that is exactly the B34/B35 shape
        // (a tree-shaken registration leaves zero registrations), so it would hide the case this
        // instrumentation exists to catch.
        //
        // Capping keeps the signal — you still learn which base is falling back, with examples —
        // while bounding the output. Marker-bearing bases are never capped: those are hard errors.
        const baseClassKey = GetClassIdentityKey(baseClass);
        if (!requiresSubclass) {
            const baseName = GetClassName(baseClass);
            const seen = (this._fallbackCountByBase.get(baseClassKey) ?? 0) + 1;
            this._fallbackCountByBase.set(baseClassKey, seen);
            if (seen === ClassFactory.MAX_FALLBACK_REPORTS_PER_BASE + 1) {
                console.warn(`ClassFactory: further '${baseName}' fallback warnings suppressed (${ClassFactory.MAX_FALLBACK_REPORTS_PER_BASE} shown). If fallback is by design for this base, mark it '@OptionalKeyedSpecialization()'.`);
                return;
            }
            if (seen > ClassFactory.MAX_FALLBACK_REPORTS_PER_BASE) {
                return;
            }
        }

        const logKey = `${baseClassKey}|${key == null ? '' : key.trim().toLowerCase()}`;
        if (this._reportedResolutionFailures.has(logKey)) return;
        this._reportedResolutionFailures.add(logKey);

        // Both early returns above are past us, so this report is really going to be emitted —
        // only now is it worth describing the failure.
        const stack = new Error().stack ?? '(stack unavailable)';
        const message = `${reason()}\nCall site:\n${stack}`;
        if (requiresSubclass) console.error(message);
        else console.warn(message);
    }

    /**
     * Returns all registrations for a given base class and key. If key is not provided, will return all registrations for the base class.
     * @param baseClass 
     * @param key 
     * @returns 
     */
    public GetAllRegistrations(baseClass: unknown, key?: string | null): ClassRegistration[] {
        if (!baseClass) {
            return [];
        }
        this.ensureIndexes();
        const baseClassKey = GetClassIdentityKey(baseClass);
        if (key === undefined || key === null) {
            const bucket = this._byBaseClass.get(baseClassKey);
            return bucket ? [...bucket] : [];
        }
        const normalizedKey = key.trim().toLowerCase();
        const bucket = this._byBaseAndKey.get(`${baseClassKey}|${normalizedKey}`);
        return bucket ? [...bucket] : [];
    }

    /**
     * Returns all registrations for a given base class whose `Key` STARTS WITH the
     * provided prefix (case-insensitive, trimmed). Useful when registrations follow
     * a naming convention with a structured prefix (e.g. `"<EntityName>:..."`).
     *
     * Prefer `GetAllRegistrationsByMetadata` when the discriminating data is
     * structured — putting tuples in the key string is fragile.
     */
    public GetAllRegistrationsByKeyPrefix(baseClass: unknown, keyPrefix: string): ClassRegistration[] {
        if (!baseClass || keyPrefix == null) return [];
        this.ensureIndexes();
        const baseClassKey = GetClassIdentityKey(baseClass);
        const bucket = this._byBaseClass.get(baseClassKey);
        if (!bucket) return [];
        const needle = keyPrefix.trim().toLowerCase();
        return bucket.filter(r => r.Key != null && r.Key.trim().toLowerCase().startsWith(needle));
    }

    /**
     * Returns all registrations for a given base class whose `Key` matches the
     * provided regex (tested against the trimmed-but-original-case key). Use for
     * more nuanced discovery patterns than the prefix helper handles.
     */
    public GetAllRegistrationsByKeyPattern(baseClass: unknown, pattern: RegExp): ClassRegistration[] {
        if (!baseClass || !pattern) return [];
        this.ensureIndexes();
        const baseClassKey = GetClassIdentityKey(baseClass);
        const bucket = this._byBaseClass.get(baseClassKey);
        if (!bucket) return [];
        return bucket.filter(r => r.Key != null && pattern.test(r.Key.trim()));
    }

    /**
     * Returns all registrations for a given base class whose attached `Metadata`
     * bag satisfies the predicate. Registrations with no metadata are passed
     * `undefined` to the predicate.
     *
     * This is the recommended discovery path for structured per-registration
     * data (e.g. form-panel slots that filter by `{ entity, slot }`). It avoids
     * the brittleness of encoding tuples into the Key string.
     */
    public GetAllRegistrationsByMetadata(
        baseClass: unknown,
        predicate: (metadata: Record<string, unknown> | undefined, registration: ClassRegistration) => boolean
    ): ClassRegistration[] {
        if (!baseClass || typeof predicate !== 'function') return [];
        this.ensureIndexes();
        const baseClassKey = GetClassIdentityKey(baseClass);
        const bucket = this._byBaseClass.get(baseClassKey);
        if (!bucket) return [];
        return bucket.filter(r => predicate(r.Metadata, r));
    }

    /**
     * Returns the registration with the highest priority for a given base class and key. If key is not provided, will return the registration with the highest priority for the base class.
     */
    public GetRegistration(baseClass: unknown, key?: string | null): ClassRegistration | null {
        if (!baseClass) return null;
        this.ensureIndexes();

        const canUseCtorCache = typeof baseClass === 'function' || typeof baseClass === 'object';
        let byKey: Map<string | null | undefined, ClassRegistration | null> | undefined;
        if (canUseCtorCache) {
            byKey = this._registrationCacheByCtor.get(baseClass as object);
            if (byKey) {
                const fastHit = byKey.get(key);
                if (fastHit !== undefined) {
                    return fastHit;
                }
            }
        }

        // Memoized fast path — avoids re-filtering the entire registration list on every call.
        const baseClassKey = GetClassIdentityKey(baseClass);
        const normalizedKey = key == null ? '' : key.trim().toLowerCase();
        const cacheKey = `${baseClassKey}|${normalizedKey}`;
        let resolved = this._registrationCache.get(cacheKey);
        if (resolved === undefined) {
            resolved = this.resolveRegistration(baseClassKey, key, normalizedKey);
            this._registrationCache.set(cacheKey, resolved);
        }

        if (canUseCtorCache) {
            // Track baseClass so a later StampClassName(baseClass, ...) invalidates this ctor cache entry
            // even if baseClass was not itself registered as a BaseClass (e.g. a second copy stamped late).
            MarkConstructorIndexed(baseClass);
            if (!byKey) {
                byKey = new Map();
                this._registrationCacheByCtor.set(baseClass as object, byKey);
            }
            byKey.set(key, resolved);
        }

        return resolved;
    }

    /**
     * Uncached core of {@link GetRegistration}: finds all matching registrations in the
     * per-base/key index and returns the highest-priority (last-registered on ties).
     */
    private resolveRegistration(baseClassKey: string, key: string | null | undefined, normalizedKey: string): ClassRegistration | null {
        const matches = key === undefined || key === null
            ? this._byBaseClass.get(baseClassKey)
            : this._byBaseAndKey.get(`${baseClassKey}|${normalizedKey}`);

        if (matches && matches.length > 0) {
            let highestPriority = 0;
            for (let i = 0; i < matches.length; i++) {
                if (matches[i].Priority > highestPriority) {
                    highestPriority = matches[i].Priority;
                }
            }

            for (let i = matches.length - 1; i >= 0; i--) {
                if (matches[i].Priority === highestPriority) {
                    return matches[i];
                }
            }
        }

        return null;
    }

    /**
     * Returns all registrations that have the specified root class, regardless of what base class was used in the registration.
     * This is useful for finding all registrations in a class hierarchy.
     * @param rootClass The root class to search for
     * @param key Optional key to filter results
     * @returns Array of matching registrations
     */
    public GetRegistrationsByRootClass(rootClass: unknown, key?: string | null): ClassRegistration[] {
        if (!rootClass) {
            return [];
        }
        this.ensureIndexes();
        const rootClassKey = GetClassIdentityKey(rootClass);
        const bucket = this._byRootClass.get(rootClassKey);
        if (!bucket) {
            return [];
        }
        if (key === undefined || key === null) {
            return [...bucket];
        }
        const normalizedKey = key.trim().toLowerCase();
        return bucket.filter(r => r.Key?.trim().toLowerCase() === normalizedKey);
    }
}

RegisterMangleProbe(ClassFactory, 'ClassFactory');


