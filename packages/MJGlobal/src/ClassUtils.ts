/**
 * Utility functions for working with class hierarchies and reflection
 */

import {
    AreMangleProbesMangled,
    BumpClassNameStampVersion,
    GetConstructorIdentityToken,
    IsConstructorIndexed,
    RegisterStaticMangleProbe,
} from './classIdentityInternal';

export interface ClassInfo {
    /**
     * The name of the class
     */
    name: string;
    /**
     * Reference to the class constructor
     */
    reference: any;
}

/**
 * Symbol key used to stamp and read unminified class names on constructor functions.
 */
export const MJ_CLASS_NAME_SYMBOL: unique symbol = Symbol.for('__mjClassName') as never;

/**
 * Internal probe class whose `.name` is mangled by production minifiers (esbuild, terser, swc,
 * webpack) whenever identifier mangling is enabled, while remaining `MJClassNameMangleProbe` in
 * unminified builds.
 */
class MJClassNameMangleProbe {}

RegisterStaticMangleProbe(MJClassNameMangleProbe, 'MJClassNameMangleProbe');

/**
 * Reads an own-property unminified class name stamp written by {@link StampClassName},
 * or returns `null` when the constructor is unstamped.
 */
function getOwnStampedClassName(ClassRef: unknown): string | null {
    if (!ClassRef || (typeof ClassRef !== 'function' && typeof ClassRef !== 'object')) {
        return null;
    }
    const symVal = (ClassRef as { [MJ_CLASS_NAME_SYMBOL]?: unknown })[MJ_CLASS_NAME_SYMBOL];
    if (typeof symVal === 'string' && Object.prototype.hasOwnProperty.call(ClassRef, MJ_CLASS_NAME_SYMBOL)) {
        const trimmed = symVal.trim();
        if (trimmed.length > 0) return trimmed;
    }
    const strVal = (ClassRef as { __mjClassName?: unknown }).__mjClassName;
    if (typeof strVal === 'string' && Object.prototype.hasOwnProperty.call(ClassRef, '__mjClassName')) {
        const trimmed = strVal.trim();
        if (trimmed.length > 0) return trimmed;
    }
    return null;
}

/**
 * Extracts a class name from `Function.prototype.toString()` when `.name` is empty,
 * ignoring anonymous `class extends Base {}` where the first token after `class` is `extends`.
 */
function getFallbackClassName(ClassRef: unknown): string {
    if (typeof ClassRef === 'function') {
        const fnString = ClassRef.toString();
        const match = fnString.match(/^class\s+(\w+)/);
        if (match && match[1] && match[1] !== 'extends') {
            return match[1];
        }
    }
    return 'Anonymous';
}

/**
 * Returns `true` when a production minifier has renamed class identifiers in this bundle
 * (for example, Angular/esbuild with `optimization.scripts: true` and `keepNames: false`).
 *
 * When `true`, an unstamped class's `.name` (such as `'i'`, `'r'`, or `'n'`) is an arbitrary
 * bundler-assigned identifier that collides across unrelated classes and chunks.
 */
export function AreClassNamesMangled(): boolean {
    return AreMangleProbesMangled();
}

/**
 * Returns `true` when `ClassRef` carries an explicit own-property unminified name stamp
 * written by {@link StampClassName} or `RegisterClassEx({ className, baseClassName })`.
 */
export function HasStampedClassName(ClassRef: unknown): boolean {
    return getOwnStampedClassName(ClassRef) !== null;
}

/**
 * Returns `true` when `ClassRef`'s class name reliably identifies the class across copies —
 * either because `ClassRef` carries an explicit own stamp from {@link StampClassName}, or
 * because the build did not mangle class names and `ClassRef` has a real (non-anonymous) name.
 */
export function ClassNameIdentifiesClass(ClassRef: unknown): boolean {
    if (getOwnStampedClassName(ClassRef) !== null) {
        return true;
    }
    if (AreMangleProbesMangled()) {
        return false;
    }
    const name = GetClassName(ClassRef);
    return name !== 'Anonymous' && name !== 'Unknown';
}

/**
 * Returns a collision-free identity key for `ClassRef` suitable for lookup maps and equality
 * checks (`ClassFactory` indexes, `AreClassesRelated`).
 *
 * - If `ClassRef` has an explicit stamp (`StampClassName`), returns that stamped name so
 *   duplicate copies across bundles still resolve together.
 * - If class names are NOT mangled (Node, dev builds) and `ClassRef` is not anonymous, returns
 *   `GetClassName(ClassRef)` so dual-loaded physical copies of a package continue to match.
 * - If class names ARE mangled and `ClassRef` is unstamped — or `ClassRef` is anonymous —
 *   returns a unique per-constructor identity token from a shared `WeakMap` so unrelated classes
 *   that a minifier renamed to `'i'`, `'r'`, or `'n'` never collide.
 */
export function GetClassIdentityKey(ClassRef: unknown): string {
    if (!ClassRef || (typeof ClassRef !== 'function' && typeof ClassRef !== 'object')) {
        return 'Unknown';
    }
    const stamped = getOwnStampedClassName(ClassRef);
    if (stamped !== null) {
        return stamped;
    }
    if (!AreMangleProbesMangled()) {
        const named = ClassRef as { name?: unknown };
        if (typeof named.name === 'string' && named.name.length > 0) {
            if (named.name !== 'Anonymous' && named.name !== 'Unknown') {
                return named.name;
            }
            return GetConstructorIdentityToken(ClassRef);
        }
        const fallbackName = getFallbackClassName(ClassRef);
        if (fallbackName !== 'Anonymous' && fallbackName !== 'Unknown') {
            return fallbackName;
        }
    }
    return GetConstructorIdentityToken(ClassRef);
}

/**
 * Stamps a class constructor with an unminified class name so that ClassFactory registration
 * and reflection can discover the true class name even under aggressive production minification.
 * Defines both `MJ_CLASS_NAME_SYMBOL` and `'__mjClassName'` as non-enumerable own properties.
 *
 * @param ClassRef The class constructor reference
 * @param className The unminified class name to assign
 */
export function StampClassName(ClassRef: unknown, className: string): void {
    if (typeof ClassRef === 'function' && typeof className === 'string' && className.trim().length > 0) {
        const trimmed = className.trim();
        const hasSym = Object.prototype.hasOwnProperty.call(ClassRef, MJ_CLASS_NAME_SYMBOL);
        const existingSym = hasSym
            ? (ClassRef as { [MJ_CLASS_NAME_SYMBOL]?: unknown })[MJ_CLASS_NAME_SYMBOL]
            : undefined;
        const hasStr = Object.prototype.hasOwnProperty.call(ClassRef, '__mjClassName');
        const existingStr = hasStr
            ? (ClassRef as { __mjClassName?: unknown }).__mjClassName
            : undefined;
        if (existingSym === trimmed && existingStr === trimmed) {
            return;
        }
        const hadPriorStamp = hasSym || hasStr;
        Object.defineProperty(ClassRef, MJ_CLASS_NAME_SYMBOL, {
            value: trimmed,
            writable: false,
            enumerable: false,
            configurable: true
        });
        Object.defineProperty(ClassRef, '__mjClassName', {
            value: trimmed,
            writable: false,
            enumerable: false,
            configurable: true
        });
        // Only invalidate ClassFactory indexes when this constructor was already indexed
        // as a base or root class, or when replacing an existing stamp. Stamping a fresh
        // subclass before registration cannot change any existing bucket key and avoids
        // O(N^2) index rebuilds during bulk RegisterClassEx({ className }) startup.
        if (hadPriorStamp || IsConstructorIndexed(ClassRef)) {
            BumpClassNameStampVersion();
        }
    }
}

/**
 * Gets the immediate superclass of the given class
 * @param ClassRef The class constructor reference
 * @returns The superclass constructor or null if no superclass
 */
export function GetSuperclass(ClassRef: any): any | null {
    if (!ClassRef || typeof ClassRef !== 'function') {
        return null;
    }
    
    const superclass = Object.getPrototypeOf(ClassRef);
    
    // Check if we've reached the top of the chain (built-in prototypes)
    if (!superclass || superclass === Function.prototype) {
        return null;
    }

    return superclass;
}

/**
 * Gets the root class in the inheritance chain (the topmost user-defined class)
 * @param ClassRef The class constructor reference
 * @returns The root class constructor
 */
export function GetRootClass(ClassRef: any): any {
    if (!ClassRef || typeof ClassRef !== 'function') {
        return ClassRef;
    }
    
    let current = ClassRef;

    while (current) {
        const superclass = Object.getPrototypeOf(current);

        // Stop when we reach built-in prototypes
        if (!superclass || superclass === Function.prototype) {
            break;
        }

        current = superclass;
    }

    return current;
}

/**
 * Checks if a class is a subclass of another class (at any level in the inheritance hierarchy)
 * Note: This checks the entire inheritance chain, not just the immediate parent
 * @param PotentialSubclass The potential subclass constructor
 * @param PotentialAncestor The potential ancestor class constructor
 * @returns True if PotentialSubclass inherits from PotentialAncestor at any level
 */
export function IsSubclassOf(PotentialSubclass: any, PotentialAncestor: any): boolean {
    if (!PotentialSubclass || !PotentialAncestor || 
        typeof PotentialSubclass !== 'function' || 
        typeof PotentialAncestor !== 'function') {
        return false;
    }
    
    // Check if they're the same class
    if (PotentialSubclass === PotentialAncestor) {
        return false; // A class is not a subclass of itself
    }
    
    // Walk up the prototype chain
    let current = PotentialSubclass;
    
    while (current) {
        current = Object.getPrototypeOf(current);
        
        if (current === PotentialAncestor) {
            return true;
        }

        // Stop when we reach built-in prototypes
        if (!current || current === Function.prototype) {
            break;
        }
    }
    
    return false;
}

/**
 * Checks if a class is a root class (has no user-defined superclass)
 * @param ClassRef The class constructor reference
 * @returns True if the class has no superclass
 */
export function IsRootClass(ClassRef: any): boolean {
    if (!ClassRef || typeof ClassRef !== 'function') {
        return false;
    }
    
    const superclass = Object.getPrototypeOf(ClassRef);
    
    // It's a root class if it has no superclass or only inherits from built-in prototypes
    return !superclass || superclass === Function.prototype;
}

/**
 * Checks if a class is a descendant of another class (at any level in the hierarchy)
 * This is an alias for IsSubclassOf with a more descriptive name
 * @param PotentialDescendant The potential descendant class constructor
 * @param PotentialAncestor The potential ancestor class constructor  
 * @returns True if PotentialDescendant inherits from PotentialAncestor at any level
 */
export function IsDescendantClassOf(PotentialDescendant: any, PotentialAncestor: any): boolean {
    return IsSubclassOf(PotentialDescendant, PotentialAncestor);
}

/**
 * Gets the complete inheritance chain for a class
 * @param ClassRef The class constructor reference
 * @returns Array of ClassInfo objects, ordered from immediate superclass to root
 */
export function GetClassInheritance(ClassRef: any): ClassInfo[] {
    const chain: ClassInfo[] = [];
    
    if (!ClassRef || typeof ClassRef !== 'function') {
        return chain;
    }
    
    let current = Object.getPrototypeOf(ClassRef);
    
    while (current) {
        // Stop when we reach built-in prototypes
        if (current === Function.prototype) {
            break;
        }

        chain.push({
            name: GetClassName(current),
            reference: current
        });

        current = Object.getPrototypeOf(current);
    }

    return chain;
}

/**
 * Gets the complete class hierarchy including the class itself
 * @param ClassRef The class constructor reference
 * @returns Array of ClassInfo objects, ordered from the class itself up to root
 */
export function GetFullClassHierarchy(ClassRef: any): ClassInfo[] {
    const chain: ClassInfo[] = [];

    if (!ClassRef || typeof ClassRef !== 'function') {
        return chain;
    }

    let current = ClassRef;

    while (current) {
        // Stop when we reach built-in prototypes
        if (current === Function.prototype) {
            break;
        }
        
        chain.push({
            name: GetClassName(current),
            reference: current
        });
        
        current = Object.getPrototypeOf(current);
    }
    
    return chain;
}

/**
 * Checks whether two classes are in the same inheritance chain, comparing by class NAME rather
 * than by object identity.
 *
 * Name comparison is deliberate and matches `ClassFactory.GetAllRegistrations`: a module can be
 * loaded more than once (bundler code-splitting, multiple resolution paths), which yields two
 * distinct constructor objects for what is logically the same class. Identity comparison reads
 * that duplicate as an unrelated class, and reads a genuine subclass whose ancestor came from the
 * other copy of the module as unrelated too.
 *
 * @param ClassA First class constructor
 * @param ClassB Second class constructor
 * @returns True when the two are the same class, or one inherits from the other at any level
 */
export function AreClassesRelated(ClassA: unknown, ClassB: unknown): boolean {
    if (!ClassA || !ClassB || typeof ClassA !== 'function' || typeof ClassB !== 'function') {
        return false;
    }

    if (ClassA === ClassB || IsSubclassOf(ClassA, ClassB) || IsSubclassOf(ClassB, ClassA)) {
        return true;
    }

    const keyA = GetClassIdentityKey(ClassA);
    const keyB = GetClassIdentityKey(ClassB);
    if (keyA === keyB) {
        return true;
    }

    const inheritsByIdentity = (descendant: unknown, ancestorKey: string): boolean =>
        GetClassInheritance(descendant).some((c) => GetClassIdentityKey(c.reference) === ancestorKey);

    return inheritsByIdentity(ClassA, keyB) || inheritsByIdentity(ClassB, keyA);
}

/**
 * Checks if a value is a class constructor (not an instance)
 * @param value The value to check
 * @returns True if the value is a class constructor
 */
export function IsClassConstructor(value: any): boolean {
    if (typeof value !== 'function') {
        return false;
    }
    
    // Check if it's a class by looking at its string representation
    const fnString = value.toString();
    
    // ES6 classes start with "class"
    if (fnString.startsWith('class ')) {
        return true;
    }
    
    // Check for constructor functions that might be transpiled classes
    // They typically have a prototype with a constructor property
    if (value.prototype && value.prototype.constructor === value) {
        // Additional check: does it look like it's meant to be instantiated?
        return fnString.includes('this.') || Object.getOwnPropertyNames(value.prototype).length > 1;
    }
    
    return false;
}

/**
 * Gets the class name safely, handling minification and anonymous classes.
 * Checks for own-property unminified class name stamps (symbol and string) before
 * falling back to constructor `.name` and string parsing.
 *
 * @param ClassRef The class constructor reference
 * @returns The class name or a fallback string
 */
export function GetClassName(ClassRef: unknown): string {
    if (!ClassRef || (typeof ClassRef !== 'function' && typeof ClassRef !== 'object')) {
        return 'Unknown';
    }

    const stamped = getOwnStampedClassName(ClassRef);
    if (stamped) {
        return stamped;
    }

    // Try to get the name property
    const named = ClassRef as { name?: unknown };
    if (typeof named.name === 'string' && named.name.length > 0) {
        return named.name;
    }

    return getFallbackClassName(ClassRef);
}

/**
 * Cache for {@link IsMemberOverridden}. Keyed by the subclass constructor, then by the base
 * class constructor, then by the member name, because the answer is a property of that exact
 * constructor pair and keying by `BaseClassRef` identity (rather than `GetClassName`) prevents
 * two minified base classes with the same mangled `.name` from sharing a cache entry.
 */
const __memberOverrideCache = new WeakMap<object, WeakMap<object, Map<string, boolean>>>();

/**
 * Determines whether a subclass has replaced `member` somewhere between `instance` and `BaseClassRef`.
 *
 * Distinguishes "the author made no choice" from "the author chose the value that happens to be the
 * default" — something a getter cannot express on its own. A base class member returning `true`
 * looks identical whether a subclass deliberately opted in or never knew the member existed, so an
 * API whose default sits in the *off* position silently disables the subclasses that most wanted it
 * on. Asking whether the member was overridden recovers the intent.
 *
 * Handles methods and accessors alike by comparing property descriptors, and finds an override
 * declared anywhere in a multi-level chain — a generated class, an application subclass, a
 * server-side subclass layered on top of it.
 *
 * @param instance The object whose class chain is inspected. A non-object returns false.
 * @param member The property name to look for.
 * @param BaseClassRef The class declaring the default implementation. A member `BaseClassRef` does
 *                     not itself declare returns false — there is no baseline to have overridden.
 * @returns True when some class below `BaseClassRef` declares `member`.
 */
export function IsMemberOverridden(instance: any, member: string, BaseClassRef: any): boolean {
    if (!instance || typeof instance !== 'object' || !member || typeof BaseClassRef !== 'function') {
        return false;
    }
    const ctor = instance.constructor;
    if (typeof ctor !== 'function') {
        return false;
    }
    // "Overridden relative to a class this object does not descend from" is not a meaningful
    // question, and answering it by walking anyway is actively wrong: the walk terminates on the
    // base prototype, so an unrelated chain is traversed to its end and the first same-named member
    // found anywhere reads as an override.
    if (!(instance instanceof BaseClassRef)) {
        return false;
    }

    // The base class constructor itself is part of the cache key, so two different bases in the
    // same chain asked about the same member cannot collide even when their `.name`s are mangled.
    let byBase = __memberOverrideCache.get(ctor);
    let perBase = byBase?.get(BaseClassRef);
    if (perBase && perBase.has(member)) {
        return perBase.get(member)!;
    }
    if (!byBase) {
        byBase = new WeakMap<object, Map<string, boolean>>();
        __memberOverrideCache.set(ctor, byBase);
    }
    if (!perBase) {
        perBase = new Map<string, boolean>();
        byBase.set(BaseClassRef, perBase);
    }

    const basePrototype = BaseClassRef.prototype;
    const base = basePrototype ? Object.getOwnPropertyDescriptor(basePrototype, member) : undefined;
    let answer = false;
    if (base) {
        let proto = Object.getPrototypeOf(instance);
        while (proto && proto !== basePrototype) {
            const own = Object.getOwnPropertyDescriptor(proto, member);
            if (own && (own.get !== base.get || own.value !== base.value)) {
                answer = true;
                break;
            }
            proto = Object.getPrototypeOf(proto);
        }
    }
    perBase.set(member, answer);
    return answer;
}