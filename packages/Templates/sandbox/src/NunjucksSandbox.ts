/**
 * @fileoverview Guards nunjucks so templates cannot run JavaScript or reach server objects.
 *
 * nunjucks has no sandbox mode, and a template can attack it at two points:
 * - **Compile time.** The compiler copies template-controlled names into the code it generates.
 *   {@link HardenNunjucksRuntime} wraps the parser that the compiler calls, so every parsed template is
 *   checked by `AssertTemplateTreeIsSafe` (`NunjucksCompileGuard.ts`) before it compiles. It also wraps
 *   the code generator's `compilePair`, which writes dictionary keys and keyword arguments.
 * - **Render time.** Every compiled template resolves bare names, member access and calls through
 *   three functions on nunjucks' shared runtime module: `contextOrFrameLookup`, `memberLookup` and
 *   `callWrap`. It builds macros with `makeMacro` and marks keyword arguments with `makeKeywordArgs`, and
 *   it finds filters and tests with the environment's `getFilter` and `getTest`, which read plain
 *   objects. Unguarded, a template can walk from any value to `Function`, or reach the render context
 *   and change the shared environment. {@link HardenNunjucksRuntime} wraps those functions in place.
 *
 * The parser, the code generator, the runtime module and the `Environment` prototype are shared by every
 * nunjucks environment in the process, so the guard covers all of them, including templates loaded
 * through `include` and `import`.
 * @module @memberjunction/nunjucks-sandbox
 */
import nunjucks from 'nunjucks';
import { IsInheritedMemberName } from './InheritedMemberNames.js';
import { AssertTemplateTreeIsSafe } from './NunjucksCompileGuard.js';
import { TemplateSandboxError } from './TemplateSandboxError.js';

/** The parts of a nunjucks render context the guard reads. */
interface NunjucksRenderContext {
    env: { globals: object };
    getVariables(): object;
}

/** The part of a nunjucks frame (template-local scope) the guard reads. */
interface NunjucksFrame {
    lookup(name: string): unknown;
}

/** A macro or call block as nunjucks builds it. The last argument can be the call's keyword arguments. */
type NunjucksMacro = (this: unknown, ...args: unknown[]) => unknown;

/**
 * The runtime functions every compiled template calls. Member names match nunjucks' runtime module.
 * Template values are arbitrary data, so they are typed `unknown`.
 */
interface NunjucksRuntimeHooks {
    memberLookup: (obj: unknown, val: unknown) => unknown;
    contextOrFrameLookup: (context: NunjucksRenderContext, frame: NunjucksFrame, name: string) => unknown;
    callWrap: (obj: unknown, name: string, context: NunjucksRenderContext, args: unknown[]) => unknown;
    makeMacro: (argNames: string[], kwargNames: string[], func: NunjucksMacro) => NunjucksMacro;
    makeKeywordArgs: (obj: object) => object;
}

/** The registries of a nunjucks environment, and the methods that find a name in them. */
interface NunjucksEnvironmentRegistries {
    filters: object;
    tests: object;
    globals: object;
    getFilter: RegistryLookup;
    getTest: RegistryLookup;
    getGlobal: RegistryLookup;
}

/** `getFilter`, `getTest` and `getGlobal`, called on an environment. nunjucks accepts any value as the name. */
type RegistryLookup = (this: NunjucksEnvironmentRegistries, name: unknown) => unknown;

/** The nunjucks parser module. The compiler calls its `parse` for every template it compiles. */
interface NunjucksParser {
    parse: (src: string, extensions?: unknown, opts?: unknown) => unknown;
}

/** The code generator's method that writes one dictionary key or keyword argument, and its value, into an object literal. */
type CompilePair = (this: unknown, node: unknown, frame: unknown) => void;

/** The nunjucks modules and classes the guard wraps or recognizes. */
interface NunjucksInternals {
    parser: NunjucksParser;
    runtime: NunjucksRuntimeHooks & { Frame: { prototype: object } };
    Environment: { prototype: NunjucksEnvironmentRegistries };
    Template: { prototype: object };
    compiler: { Compiler: { prototype: { compilePair: CompilePair } } };
    lib: object;
    lexer: object;
    nodes: object;
}
const NUNJUCKS = nunjucks as typeof nunjucks & NunjucksInternals;

/** Any function a guard can replace. */
type GuardableHook = (...args: never[]) => unknown;

/** Member names that lead from a value to its constructor or prototype, and from there to `Function`. */
const RESTRICTED_MEMBER_NAMES: ReadonlySet<string> = new Set([
    'constructor',
    'prototype',
    '__proto__',
    '__defineGetter__',
    '__defineSetter__',
    '__lookupGetter__',
    '__lookupSetter__',
]);

/** Values a template may never hold: constructors that compile code from strings, and reflection over any object. */
const RESTRICTED_VALUES: ReadonlySet<unknown> = new Set<unknown>([
    Function,
    (async () => undefined).constructor,
    (function* () { /* generator constructor reference only */ }).constructor,
    (async function* () { /* async generator constructor reference only */ }).constructor,
    globalThis.eval,
    Object,
    Reflect,
    globalThis,
    globalThis.process,
].filter((value) => value !== undefined && value !== null));

/** nunjucks' base `Obj` class, which render contexts and templates extend. */
const NUNJUCKS_OBJ_PROTOTYPE: object = Object.getPrototypeOf(NUNJUCKS.Template.prototype);

/** nunjucks' base `EmitterObj` class, which environments and loaders extend. */
const NUNJUCKS_EMITTER_PROTOTYPE: object = Object.getPrototypeOf(NUNJUCKS.Environment.prototype);

/** Prototypes of the objects nunjucks uses to render: contexts and templates, environments and loaders, and frames. */
const NUNJUCKS_OBJECT_PROTOTYPES: readonly object[] = [NUNJUCKS_OBJ_PROTOTYPE, NUNJUCKS_EMITTER_PROTOTYPE, NUNJUCKS.runtime.Frame.prototype];

/** The nunjucks module and its submodules. */
const NUNJUCKS_MODULES: ReadonlySet<unknown> = new Set<unknown>([
    nunjucks, NUNJUCKS.runtime, NUNJUCKS.parser, NUNJUCKS.lib, NUNJUCKS.compiler, NUNJUCKS.lexer, NUNJUCKS.nodes,
]);

/** Combined singleton set checked on every property/call lookup inside templates. */
const BLOCKED_SINGLETONS: ReadonlySet<unknown> = new Set<unknown>([...RESTRICTED_VALUES, ...NUNJUCKS_MODULES]);

/** Guards this module installed, so hardening again does not wrap a guard in another guard. */
const installedGuards = new WeakSet<GuardableHook>();

/**
 * Guards the nunjucks parser, code generator and runtime used by every nunjucks environment in this process. After this call:
 * - a template whose names could change the compiled code fails to compile (see `AssertTemplateTreeIsSafe`)
 * - a macro or call-block argument that a call leaves out is filled only from a keyword argument that the
 *   call itself passes under that name, never from a member the keyword arguments inherit, so otherwise it
 *   reads as empty
 * - keyword arguments written at a call site must be an ordinary object literal: ones that inherit from anything
 *   but `Object.prototype`, or that use a name that every object inherits (or `prototype`), throw, and the code
 *   generator refuses such a name as a dictionary key or keyword argument too; keyword arguments passed as a
 *   value (from render data, for example) are read through a copy of their own keys
 * - a filter, test or global resolves only to a name the environment registered itself, never to a member
 *   that every object inherits (such as `hasOwnProperty`); an object, a function or a symbol is refused as the name
 * - a member named `constructor`, `prototype`, `__proto__` or one of the `__define/lookup Getter/Setter__`
 *   accessors, written literally or computed while rendering, reads as `undefined`, unless it is an object's
 *   own data that is not a function; `__proto__` always reads as `undefined`
 * - a bare name resolves only to a template variable, an own key of the render data, or an own environment
 *   global, never to a property that the render data or the globals inherit
 * - a template may not read a member of the render context, an environment, a loader, a frame, a
 *   template or a nunjucks module, and a lookup or call that would return one of them throws
 * - a lookup or call that would produce or use `Function` (or its async and generator variants), `eval`,
 *   `Object`, `Reflect`, `globalThis` or `process` throws a {@link TemplateSandboxError}
 *
 * Safe to call any number of times: a hook that already carries the guard is left as it is.
 */
const guardGetFilter = guardRegistryLookup('filters');
const guardGetTest = guardRegistryLookup('tests');
const guardGetGlobal = guardRegistryLookup('globals');

let lastParserParse: GuardableHook | undefined;
let lastCompilePair: GuardableHook | undefined;
let lastMemberLookup: GuardableHook | undefined;
let lastContextOrFrameLookup: GuardableHook | undefined;
let lastCallWrap: GuardableHook | undefined;
let lastMakeMacro: GuardableHook | undefined;
let lastMakeKeywordArgs: GuardableHook | undefined;
let lastGetFilter: GuardableHook | undefined;
let lastGetTest: GuardableHook | undefined;
let lastGetGlobal: GuardableHook | undefined;

export function HardenNunjucksRuntime(): void {
    const { parser, compiler, runtime, Environment } = NUNJUCKS;
    const compilerProto = compiler.Compiler.prototype;
    const envProto = Environment.prototype;
    if (
        parser.parse === lastParserParse &&
        compilerProto.compilePair === lastCompilePair &&
        runtime.memberLookup === lastMemberLookup &&
        runtime.contextOrFrameLookup === lastContextOrFrameLookup &&
        runtime.callWrap === lastCallWrap &&
        runtime.makeMacro === lastMakeMacro &&
        runtime.makeKeywordArgs === lastMakeKeywordArgs &&
        envProto.getFilter === lastGetFilter &&
        envProto.getTest === lastGetTest &&
        envProto.getGlobal === lastGetGlobal
    ) {
        return;
    }
    installGuard(parser, 'parse', guardParse);
    installGuard(compilerProto, 'compilePair', guardCompilePair);
    installGuard(runtime, 'memberLookup', guardMemberLookup);
    installGuard(runtime, 'contextOrFrameLookup', guardContextOrFrameLookup);
    installGuard(runtime, 'callWrap', guardCallWrap);
    installGuard(runtime, 'makeMacro', guardMakeMacro);
    installGuard(runtime, 'makeKeywordArgs', guardMakeKeywordArgs);
    installGuard(envProto, 'getFilter', guardGetFilter);
    installGuard(envProto, 'getTest', guardGetTest);
    installGuard(envProto, 'getGlobal', guardGetGlobal);
    lastParserParse = parser.parse;
    lastCompilePair = compilerProto.compilePair;
    lastMemberLookup = runtime.memberLookup;
    lastContextOrFrameLookup = runtime.contextOrFrameLookup;
    lastCallWrap = runtime.callWrap;
    lastMakeMacro = runtime.makeMacro;
    lastMakeKeywordArgs = runtime.makeKeywordArgs;
    lastGetFilter = envProto.getFilter;
    lastGetTest = envProto.getTest;
    lastGetGlobal = envProto.getGlobal;
}

/** Replaces one hook with its guarded version, unless the hook is already a guard. */
function installGuard<K extends PropertyKey, T extends Record<K, GuardableHook>>(
    target: T,
    hook: K,
    guard: (original: T[K]) => T[K],
): void {
    if (installedGuards.has(target[hook])) {
        return;
    }
    const guarded = guard(target[hook]);
    installedGuards.add(guarded);
    target[hook] = guarded;
}

/** Parsing for the compiler: the tree is checked before nunjucks compiles it. */
function guardParse(original: NunjucksParser['parse']): NunjucksParser['parse'] {
    return (src, extensions, opts) => {
        const tree = original(src, extensions, opts);
        AssertTemplateTreeIsSafe(tree);
        return tree;
    };
}

/**
 * The code generator writes a dictionary key or keyword argument as an object-literal key. A key that
 * `IsInheritedMemberName` matches is refused here as well, so one that reaches the code generator without
 * passing the parse-time check still cannot become an object-literal key.
 */
function guardCompilePair(original: CompilePair): CompilePair {
    return function guardedCompilePair(this: unknown, node: unknown, frame: unknown): void {
        const key = pairKeyName(node);
        if (key !== undefined && IsInheritedMemberName(key)) {
            throw new TemplateSandboxError(`Templates may not use "${key}" as a dictionary key or keyword argument`);
        }
        original.call(this, node, frame);
    };
}

/**
 * `runtime.makeMacro`, which builds every macro and call block. The macro it returns fills an argument that a
 * call leaves out by reading the call's keyword arguments, and stores extra positional values in them. The
 * guard gives nunjucks a copy of the keyword arguments without a prototype, holding only the keys the call
 * passed, so neither step can reach an inherited member.
 */
function guardMakeMacro(original: NunjucksRuntimeHooks['makeMacro']): NunjucksRuntimeHooks['makeMacro'] {
    return (argNames, kwargNames, func) => {
        const macro = original(argNames, kwargNames, func);
        return function guardedMacro(this: unknown, ...macroArgs: unknown[]): unknown {
            return macro.apply(this, withOwnKeywordArguments(macroArgs));
        };
    };
}

/**
 * The call's arguments, with its keyword arguments replaced by a copy of their own keys in an object without a
 * prototype. A call without keyword arguments gets an empty copy, because nunjucks would read from a new plain object.
 */
function withOwnKeywordArguments(macroArgs: unknown[]): unknown[] {
    const last = macroArgs[macroArgs.length - 1];
    const hasKeywordArguments = isKeywordArguments(last);
    const ownKeywordArguments: Record<string, unknown> = Object.create(null);
    if (hasKeywordArguments) {
        for (const key of Object.keys(last)) {
            ownKeywordArguments[key] = readMember(last, key);
        }
    }
    ownKeywordArguments.__keywords = true;
    return [...(hasKeywordArguments ? macroArgs.slice(0, -1) : macroArgs), ownKeywordArguments];
}

/** Keyword arguments as nunjucks recognizes them: an object or function that owns `__keywords`. */
function isKeywordArguments(value: unknown): value is object {
    return (typeof value === 'object' || typeof value === 'function') && value !== null && Object.hasOwn(value, '__keywords');
}

/**
 * `runtime.makeKeywordArgs`, which marks the object literal that a call site passes as keyword arguments. It must
 * inherit from `Object.prototype`, as an object literal does, and must not own a key that `IsInheritedMemberName` matches.
 */
function guardMakeKeywordArgs(original: NunjucksRuntimeHooks['makeKeywordArgs']): NunjucksRuntimeHooks['makeKeywordArgs'] {
    return (obj) => {
        if (Object.getPrototypeOf(obj) !== Object.prototype || Object.getOwnPropertyNames(obj).some((key) => IsInheritedMemberName(key))) {
            throw new TemplateSandboxError('Templates may only pass keyword arguments that are a plain object with ordinary names');
        }
        return original(obj);
    };
}

/**
 * `env.getFilter(name)`, `env.getTest(name)` and `env.getGlobal(name)`. nunjucks keeps each registry in a
 * plain object, so a name such as `toString` would find the member every object inherits. Only a name the
 * environment registered itself resolves. A name that is not there at all still fails as nunjucks reports it.
 *
 * The `select` and `reject` filters pass a template value as the name. The name is converted to a key once,
 * and nunjucks receives that same key, so it reads the key the guard checked. An object, a function or a
 * symbol is refused before conversion, because converting it could run template code.
 */
function guardRegistryLookup(registry: 'filters' | 'tests' | 'globals'): (original: RegistryLookup) => RegistryLookup {
    return (original) => function guardedRegistryLookup(this: NunjucksEnvironmentRegistries, name: unknown): unknown {
        if ((typeof name === 'object' && name !== null) || typeof name === 'function' || typeof name === 'symbol') {
            throw new TemplateSandboxError('Templates may not use an object, a function or a symbol as the name of a filter, test or global');
        }
        const key = String(name);
        const entries = this[registry];
        if (key in entries && !Object.hasOwn(entries, key)) {
            throw new TemplateSandboxError(`Templates may only use filters, tests and globals that the environment registered ("${key}")`);
        }
        return original.call(this, key);
    };
}

/**
 * `obj.key` and `obj[key]`. The key is converted to a string once, so a computed key cannot change
 * between the check and the read. The member is read once (`memberVal`), checked against restricted/nunjucks
 * values, and returned directly (or bound to `obj` when it is a method, matching nunjucks' `memberLookup`
 * without evaluating `obj[key]` a second time).
 */
function guardMemberLookup(_original: NunjucksRuntimeHooks['memberLookup']): NunjucksRuntimeHooks['memberLookup'] {
    return (obj, val) => {
        if (obj === undefined || obj === null || typeof val === 'symbol') {
            return undefined;
        }
        return resolveGuardedMember(obj, String(val));
    };
}

/**
 * Safely resolves a single member access (`obj[key]`) under the exact same rules enforced by
 * {@link HardenNunjucksRuntime}'s `memberLookup` guard. Shared between the compiled-Nunjucks
 * sandbox and the pure-interpolation fast path so both uphold identical invariants.
 */
export function ResolveSafeMemberLookup(obj: unknown, key: string): unknown {
    if (obj === undefined || obj === null) {
        return undefined;
    }
    return resolveGuardedMember(obj, key);
}

function resolveGuardedMember(obj: unknown, key: string): unknown {
    if (isNunjucksObject(obj)) {
        throw new TemplateSandboxError(`Templates may not read members of the render context or other nunjucks objects (reading "${key}")`);
    }
    if (RESTRICTED_MEMBER_NAMES.has(key) && !isOwnDataValue(obj, key)) {
        return undefined;
    }
    if (RESTRICTED_VALUES.has(obj)) {
        throw new TemplateSandboxError(`Templates may not access members of a restricted value (reading "${key}")`);
    }
    const memberVal = readMember(obj, key);
    if (isRestrictedOrNunjucksValue(memberVal)) {
        throw new TemplateSandboxError(`Templates may not access the member "${key}"`);
    }
    if (typeof memberVal === 'function') {
        return function (...args: unknown[]): unknown {
            return (memberVal as (...callArgs: unknown[]) => unknown).apply(obj, args);
        };
    }
    return memberVal;
}

/**
 * Safely resolves a root binding name (`{{ name }}`) against own keys of `data` then own keys of
 * `globals`, enforcing the same prototype/singleton restrictions as `guardContextOrFrameLookup`.
 */
export function ResolveSafeRootBinding(
    data: Record<string, unknown>,
    globals: Record<string, unknown> | undefined,
    name: string,
): unknown {
    if (name === '__proto__') {
        return undefined;
    }
    const value = Object.hasOwn(data, name)
        ? readMember(data, name)
        : (globals && Object.hasOwn(globals, name) ? readMember(globals, name) : undefined);
    if (value === undefined || (RESTRICTED_MEMBER_NAMES.has(name) && typeof value === 'function')) {
        return undefined;
    }
    if (isRestrictedOrNunjucksValue(value)) {
        throw new TemplateSandboxError(`Templates may not access the name "${name}"`);
    }
    return value;
}

/**
 * A bare name such as `{{ user }}`: a template variable, then an own key of the render data, then an own
 * environment global. The guard resolves the name itself, because nunjucks would also return members
 * that the render data or the globals inherit.
 */
function guardContextOrFrameLookup(): NunjucksRuntimeHooks['contextOrFrameLookup'] {
    return (context, frame, name) => {
        if (name === '__proto__') {
            return undefined;
        }
        const value = ownBinding(context, frame, name);
        if (value === undefined || (RESTRICTED_MEMBER_NAMES.has(name) && typeof value === 'function')) {
            return undefined;
        }
        if (isRestrictedOrNunjucksValue(value, context)) {
            throw new TemplateSandboxError(`Templates may not access the name "${name}"`);
        }
        return value;
    };
}

/** A call such as `{{ fn(x) }}`. nunjucks passes the render context as `this`, so a call may not return it. */
function guardCallWrap(original: NunjucksRuntimeHooks['callWrap']): NunjucksRuntimeHooks['callWrap'] {
    return (obj, name, context, args) => {
        if (isRestrictedOrNunjucksValue(obj, context)) {
            throw new TemplateSandboxError(`Templates may not access the function "${name}"`);
        }
        const result = original(obj, name, context, args);
        if (isRestrictedOrNunjucksValue(result, context)) {
            throw new TemplateSandboxError(`Templates may not access the value returned by "${name}"`);
        }
        return result;
    };
}

/** The value of a bare name: a template variable, else an own key of the render data, else an own environment global. */
function ownBinding(context: NunjucksRenderContext, frame: NunjucksFrame, name: string): unknown {
    const variable = frame.lookup(name);
    if (variable !== undefined) {
        return variable;
    }
    const data = context.getVariables();
    if (Object.hasOwn(data, name)) {
        return readMember(data, name);
    }
    const globals = context.env.globals;
    return Object.hasOwn(globals, name) ? readMember(globals, name) : undefined;
}

/**
 * True when an object (not a function) stores data that is not a function under `key` itself, as
 * `{"constructor": "Acme"}` does. A prototype's own `constructor` is a function, so it never counts,
 * and neither does `__proto__`.
 */
function isOwnDataValue(obj: unknown, key: string): boolean {
    return key !== '__proto__'
        && typeof obj === 'object' && obj !== null
        && Object.hasOwn(obj, key)
        && typeof readMember(obj, key) !== 'function';
}

/** Checks whether a non-plain object inherits from an internal nunjucks runtime prototype. */
function isNunjucksInstancePrototype(value: object): boolean {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === Array.prototype || proto === null) {
        return false;
    }
    return NUNJUCKS_OBJECT_PROTOTYPES.some((prototype) => prototype.isPrototypeOf(value));
}

/** True for the render context, an environment, a loader, a frame, a template or a nunjucks module. */
function isNunjucksObject(value: unknown): boolean {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    return NUNJUCKS_MODULES.has(value) || isNunjucksInstancePrototype(value);
}

/** Reads a member the way a template does, including members of primitive strings and numbers. */
function readMember(obj: unknown, key: string): unknown {
    return (obj as { readonly [member: string]: unknown })[key];
}

/** The text of a dictionary key or keyword argument (a symbol or a quoted string), or `undefined` for any other key. */
function pairKeyName(pair: unknown): string | undefined {
    const key = typeof pair === 'object' && pair !== null ? readMember(pair, 'key') : undefined;
    const value = typeof key === 'object' && key !== null ? readMember(key, 'value') : undefined;
    return typeof value === 'string' ? value : undefined;
}

/** Returns true when a lookup or call would give a template a restricted value, the render context or another nunjucks object. */
function isRestrictedOrNunjucksValue(value: unknown, context?: NunjucksRenderContext): boolean {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
        return false;
    }
    if (context !== undefined && value === context) {
        return true;
    }
    if (BLOCKED_SINGLETONS.has(value)) {
        return true;
    }
    return typeof value === 'object' && isNunjucksInstancePrototype(value);
}
