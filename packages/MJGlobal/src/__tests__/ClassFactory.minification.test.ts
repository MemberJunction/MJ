import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ClassFactory } from '../ClassFactory';
import {
    GetClassName,
    GetClassIdentityKey,
    AreClassNamesMangled,
    ClassNameIdentifiesClass,
    StampClassName,
    MJ_CLASS_NAME_SYMBOL,
    AreClassesRelated,
    GetClassInheritance,
    GetFullClassHierarchy,
    IsMemberOverridden,
} from '../ClassUtils';
import { GetClassNameStampVersion } from '../classIdentityInternal';
import { BaseSingleton } from '../BaseSingleton';
import { RegisterClassEx } from '../RegisterClass';
import { MJGlobal } from '../Global';

describe('ClassFactory Minification Safety', () => {
    describe('StampClassName and GetClassName', () => {
        it('preserves true class name when .name property is mangled', () => {
            class BaseWidget {
                public render(): string {
                    return 'base';
                }
            }

            // Simulate minifier mangling .name to single-character identifier 'a'
            Object.defineProperty(BaseWidget, 'name', { value: 'a', configurable: true });
            expect(BaseWidget.name).toBe('a');

            // Before stamping, GetClassName falls back to the mangled name 'a'
            expect(GetClassName(BaseWidget)).toBe('a');

            // Stamp the unmangled name
            StampClassName(BaseWidget, 'BaseWidget');

            // Now GetClassName returns 'BaseWidget' despite .name being 'a'
            expect(GetClassName(BaseWidget)).toBe('BaseWidget');
            expect((BaseWidget as { __mjClassName?: unknown }).__mjClassName).toBe('BaseWidget');
            expect((BaseWidget as { [MJ_CLASS_NAME_SYMBOL]?: unknown })[MJ_CLASS_NAME_SYMBOL]).toBe('BaseWidget');
        });

        it('ignores null, undefined, empty, or non-function in StampClassName', () => {
            const notAClass = { name: 'Foo' };
            StampClassName(notAClass, 'Foo');
            expect((notAClass as { __mjClassName?: unknown }).__mjClassName).toBeUndefined();
            expect(GetClassName(notAClass)).toBe('Foo');

            class DummyClass {}
            StampClassName(DummyClass, '');
            StampClassName(DummyClass, '   ');
            expect(GetClassName(DummyClass)).toBe('DummyClass');
        });

        it('does NOT let an unstamped subclass inherit the parent class name via prototype chain', () => {
            class ParentEntity {
                public id: string = 'parent';
            }

            StampClassName(ParentEntity, 'ParentEntity');
            expect(GetClassName(ParentEntity)).toBe('ParentEntity');

            // Subclass inherits from ParentEntity along the constructor prototype chain
            class ChildEntity extends ParentEntity {
                public childProp: number = 42;
            }

            // ChildEntity does NOT have its own stamp; its .name is 'ChildEntity'
            // Object.getPrototypeOf(ChildEntity) === ParentEntity, so ParentEntity.__mjClassName is visible
            // on the prototype chain, but GetClassName must check own-property!
            expect(Object.prototype.hasOwnProperty.call(ChildEntity, '__mjClassName')).toBe(false);
            expect(Object.prototype.hasOwnProperty.call(ChildEntity, MJ_CLASS_NAME_SYMBOL)).toBe(false);

            // GetClassName must return 'ChildEntity' (its own name), NEVER 'ParentEntity'
            expect(GetClassName(ChildEntity)).toBe('ChildEntity');

            // Now mangle ChildEntity.name to 'b'
            Object.defineProperty(ChildEntity, 'name', { value: 'b', configurable: true });
            // Since ChildEntity is unstamped and .name is 'b', GetClassName must return 'b', NEVER 'ParentEntity'
            expect(GetClassName(ChildEntity)).toBe('b');

            // Now stamp ChildEntity with its own name
            StampClassName(ChildEntity, 'ChildEntity');
            expect(GetClassName(ChildEntity)).toBe('ChildEntity');
        });

        it('supports GetClassInheritance and GetFullClassHierarchy with mangled stamped classes', () => {
            class RootItem {}
            class MiddleItem extends RootItem {}
            class LeafItem extends MiddleItem {}

            StampClassName(RootItem, 'RootItem');
            StampClassName(MiddleItem, 'MiddleItem');
            StampClassName(LeafItem, 'LeafItem');

            // Mangle all their .name properties
            Object.defineProperty(RootItem, 'name', { value: 'r', configurable: true });
            Object.defineProperty(MiddleItem, 'name', { value: 'm', configurable: true });
            Object.defineProperty(LeafItem, 'name', { value: 'l', configurable: true });

            const inheritance = GetClassInheritance(LeafItem);
            expect(inheritance.map((i) => i.name)).toEqual(['MiddleItem', 'RootItem']);

            const full = GetFullClassHierarchy(LeafItem);
            expect(full.map((i) => i.name)).toEqual(['LeafItem', 'MiddleItem', 'RootItem']);
        });

        it('correctly compares AreClassesRelated when names are mangled but stamped', () => {
            class AlphaBase {}
            class AlphaSub extends AlphaBase {}
            class BetaOther {}

            StampClassName(AlphaBase, 'AlphaBase');
            StampClassName(AlphaSub, 'AlphaSub');
            StampClassName(BetaOther, 'BetaOther');

            // Mangle all names to 'x'
            Object.defineProperty(AlphaBase, 'name', { value: 'x', configurable: true });
            Object.defineProperty(AlphaSub, 'name', { value: 'x', configurable: true });
            Object.defineProperty(BetaOther, 'name', { value: 'x', configurable: true });

            // AlphaSub and AlphaBase are related
            expect(AreClassesRelated(AlphaSub, AlphaBase)).toBe(true);
            expect(AreClassesRelated(AlphaBase, AlphaSub)).toBe(true);

            // BetaOther is unrelated
            expect(AreClassesRelated(AlphaBase, BetaOther)).toBe(false);
            expect(AreClassesRelated(AlphaSub, BetaOther)).toBe(false);
        });
    });

    describe('ClassFactory with Mangled Class Names', () => {
        let factory: ClassFactory;

        beforeEach(() => {
            factory = new ClassFactory();
        });

        it('registers, indexes, and creates instances when Base and Sub class names are mangled', () => {
            class EngineBase {
                public run(): string {
                    return 'base';
                }
            }

            class CustomEngine extends EngineBase {
                public override run(): string {
                    return 'custom';
                }
            }

            StampClassName(EngineBase, 'EngineBase');
            StampClassName(CustomEngine, 'CustomEngine');

            // Mangle both constructor .name properties
            Object.defineProperty(EngineBase, 'name', { value: 'a', configurable: true });
            Object.defineProperty(CustomEngine, 'name', { value: 'b', configurable: true });

            factory.Register(EngineBase, CustomEngine, 'custom-v1', 10, true);

            // GetAllRegistrations using Base class
            const allRegs = factory.GetAllRegistrations(EngineBase);
            expect(allRegs.length).toBe(1);
            expect(allRegs[0].SubClass).toBe(CustomEngine);

            // Keyed GetAllRegistrations
            const keyedRegs = factory.GetAllRegistrations(EngineBase, 'custom-v1');
            expect(keyedRegs.length).toBe(1);

            // GetRegistration
            const reg = factory.GetRegistration(EngineBase, 'custom-v1');
            expect(reg).not.toBeNull();
            expect(reg?.SubClass).toBe(CustomEngine);

            // CreateInstance returns custom subclass instance
            const instance = factory.CreateInstance<EngineBase>(EngineBase, 'custom-v1');
            expect(instance).not.toBeNull();
            expect(instance?.run()).toBe('custom');
        });

        it('supports GetRegistrationsByRootClass when root class is mangled and stamped', () => {
            class HierarchyRoot {}
            class HierarchyMid extends HierarchyRoot {}
            class HierarchyLeaf extends HierarchyMid {}

            StampClassName(HierarchyRoot, 'HierarchyRoot');
            StampClassName(HierarchyMid, 'HierarchyMid');
            StampClassName(HierarchyLeaf, 'HierarchyLeaf');

            Object.defineProperty(HierarchyRoot, 'name', { value: 'a', configurable: true });
            Object.defineProperty(HierarchyMid, 'name', { value: 'b', configurable: true });
            Object.defineProperty(HierarchyLeaf, 'name', { value: 'c', configurable: true });

            factory.Register(HierarchyMid, HierarchyLeaf, 'leaf-key', 0, true);

            const byRoot = factory.GetRegistrationsByRootClass(HierarchyRoot);
            expect(byRoot.length).toBe(1);
            expect(byRoot[0].SubClass).toBe(HierarchyLeaf);
        });

        it('works with RegisterLazyLoader when base class name is mangled and stamped', async () => {
            class LazyBase {
                public execute(): string {
                    return 'lazy';
                }
            }

            class LazyChild extends LazyBase {
                public override execute(): string {
                    return 'loaded-child';
                }
            }

            StampClassName(LazyBase, 'LazyBase');
            StampClassName(LazyChild, 'LazyChild');

            Object.defineProperty(LazyBase, 'name', { value: 'mangled_base', configurable: true });
            Object.defineProperty(LazyChild, 'name', { value: 'mangled_child', configurable: true });

            const loaderSpy = vi.fn(async (baseClassName: string, key: string): Promise<boolean> => {
                expect(baseClassName).toBe('LazyBase');
                expect(key).toBe('lazy-key');
                // Simulate lazy module loading registering the class
                factory.Register(LazyBase, LazyChild, key, 0, true);
                return true;
            });

            factory.RegisterLazyLoader(loaderSpy);

            const result = await factory.CreateInstanceAsync<LazyBase>(LazyBase, 'lazy-key');
            expect(loaderSpy).toHaveBeenCalledTimes(1);
            expect(result).not.toBeNull();
            expect(result?.execute()).toBe('loaded-child');
        });

        it('stamps class names via RegisterClassEx options bag (className and baseClassName)', () => {
            class DecoratorBase {}
            class DecoratorSub extends DecoratorBase {}

            // Mangle .name before applying RegisterClassEx
            Object.defineProperty(DecoratorBase, 'name', { value: 'min_base', configurable: true });
            Object.defineProperty(DecoratorSub, 'name', { value: 'min_sub', configurable: true });

            // Apply RegisterClassEx decorator manually
            const decorator = RegisterClassEx(DecoratorBase, {
                className: 'ExplicitSubClass',
                baseClassName: 'ExplicitBaseClass',
                key: 'explicit-key',
                skipNullKeyWarning: true,
            });
            decorator(DecoratorSub);

            expect(GetClassName(DecoratorBase)).toBe('ExplicitBaseClass');
            expect(GetClassName(DecoratorSub)).toBe('ExplicitSubClass');

            // Check that MJGlobal factory registered it under the stamped names
            const reg = MJGlobal.Instance.ClassFactory.GetRegistration(DecoratorBase, 'explicit-key');
            expect(reg).not.toBeNull();
            expect(reg?.SubClass).toBe(DecoratorSub);
        });
    });

    describe('Unstamped Colliding Mangled Names (esbuild/Angular optimization.scripts)', () => {
        let factory: ClassFactory;

        function renameClass(ctor: object, name: string): void {
            Object.defineProperty(ctor, 'name', { value: name, configurable: true });
        }

        beforeEach(() => {
            factory = new ClassFactory();
            // Simulate a mangling minifier renaming every class in the bundle, ClassFactory included.
            renameClass(ClassFactory, 'Q');
        });

        afterEach(() => {
            renameClass(ClassFactory, 'ClassFactory');
            vi.restoreAllMocks();
        });

        it('detects mangled bundles and assigns distinct identity keys to unstamped colliding bases', () => {
            expect(AreClassNamesMangled()).toBe(true);

            class BaseForm {}
            class BaseResource {}
            renameClass(BaseForm, 'i');
            renameClass(BaseResource, 'i');

            expect(GetClassName(BaseForm)).toBe('i');
            expect(GetClassName(BaseResource)).toBe('i');
            expect(GetClassIdentityKey(BaseForm)).not.toBe(GetClassIdentityKey(BaseResource));
            expect(GetClassIdentityKey(BaseForm)).toBe(GetClassIdentityKey(BaseForm));
        });

        it('isolates registrations, keyed lookups, prefix/pattern/metadata queries, and root queries across unstamped bases sharing "i" and "r"', () => {
            class BaseForm {
                public kind = 'form-base';
            }
            class BasePanel {
                public kind = 'panel-base';
            }
            class BaseResource {
                public kind = 'resource-base';
            }
            class BaseEntityLike {
                public kind = 'entity-base';
            }
            class BaseRemotableOpLike {
                public kind = 'op-base';
            }

            class UsersForm extends BaseForm {
                public override kind = 'users-form';
            }
            class TagPanel extends BasePanel {
                public override kind = 'tag-panel';
            }
            class HomeResource extends BaseResource {
                public override kind = 'home-resource';
            }
            class UsersEntity extends BaseEntityLike {
                public override kind = 'users-entity';
            }
            class EchoOp extends BaseRemotableOpLike {
                public override kind = 'echo-op';
            }

            // Reproduce the exact esbuild minification collision observed in production:
            // multiple unrelated base classes all minified to 'i' or 'r'.
            renameClass(BaseForm, 'i');
            renameClass(BasePanel, 'i');
            renameClass(BaseResource, 'i');
            renameClass(BaseEntityLike, 'r');
            renameClass(BaseRemotableOpLike, 'r');

            factory.Register(BaseForm, UsersForm, 'shared-key', 0, true, false, { slot: 'form' });
            factory.Register(BasePanel, TagPanel, 'panel:tag', 0, true, false, { slot: 'after-fields' });
            factory.Register(BaseResource, HomeResource, 'shared-key', 0, true, false, { slot: 'resource' });
            factory.Register(BaseEntityLike, UsersEntity, 'MJ: Users', 0, true);
            factory.Register(BaseRemotableOpLike, EchoOp, 'echo', 0, true);

            // GetAllRegistrations must never mix buckets sharing mangled '.name'
            expect(factory.GetAllRegistrations(BaseForm).map((r) => r.SubClass)).toEqual([UsersForm]);
            expect(factory.GetAllRegistrations(BasePanel).map((r) => r.SubClass)).toEqual([TagPanel]);
            expect(factory.GetAllRegistrations(BaseResource).map((r) => r.SubClass)).toEqual([HomeResource]);
            expect(factory.GetAllRegistrations(BaseEntityLike).map((r) => r.SubClass)).toEqual([UsersEntity]);
            expect(factory.GetAllRegistrations(BaseRemotableOpLike).map((r) => r.SubClass)).toEqual([EchoOp]);

            // Same key across colliding bases resolves independently and caches independently
            expect(factory.GetRegistration(BaseForm, 'shared-key')?.SubClass).toBe(UsersForm);
            expect(factory.GetRegistration(BaseResource, 'shared-key')?.SubClass).toBe(HomeResource);
            expect(factory.GetRegistration(BasePanel, 'shared-key')).toBeNull();
            expect(factory.CreateInstance<BaseForm>(BaseForm, 'shared-key')?.kind).toBe('users-form');
            expect(factory.CreateInstance<BaseResource>(BaseResource, 'shared-key')?.kind).toBe('home-resource');

            // Prefix, pattern, metadata, and root-class queries stay isolated
            expect(factory.GetAllRegistrationsByKeyPrefix(BasePanel, 'panel:').map((r) => r.SubClass)).toEqual([TagPanel]);
            expect(factory.GetAllRegistrationsByKeyPrefix(BaseForm, 'panel:')).toEqual([]);
            expect(factory.GetAllRegistrationsByKeyPattern(BaseForm, /^shared/)).toHaveLength(1);
            expect(factory.GetAllRegistrationsByMetadata(BasePanel, (m) => m?.slot === 'after-fields').map((r) => r.SubClass)).toEqual([TagPanel]);
            expect(factory.GetAllRegistrationsByMetadata(BaseForm, () => true)).toHaveLength(1);
            expect(factory.GetRegistrationsByRootClass(BaseEntityLike).map((r) => r.SubClass)).toEqual([UsersEntity]);
            expect(factory.GetRegistrationsByRootClass(BaseRemotableOpLike).map((r) => r.SubClass)).toEqual([EchoOp]);
        });

        it('treats unrelated unstamped mangled classes as unrelated in AreClassesRelated while preserving real inheritance', () => {
            class AlphaBase {}
            class AlphaSub extends AlphaBase {}
            class BetaBase {}
            class BetaSub extends BetaBase {}

            renameClass(AlphaBase, 'i');
            renameClass(AlphaSub, 'e');
            renameClass(BetaBase, 'i');
            renameClass(BetaSub, 'e');

            expect(AreClassesRelated(AlphaBase, BetaBase)).toBe(false);
            expect(AreClassesRelated(AlphaSub, BetaSub)).toBe(false);
            expect(AreClassesRelated(AlphaSub, BetaBase)).toBe(false);
            expect(AreClassesRelated(BetaSub, AlphaBase)).toBe(false);

            // Real inheritance chain still reports related
            expect(AreClassesRelated(AlphaSub, AlphaBase)).toBe(true);
            expect(AreClassesRelated(AlphaBase, AlphaSub)).toBe(true);
            expect(AreClassesRelated(AlphaBase, AlphaBase)).toBe(true);
        });

        it('still warns on unrelated collisions and stays silent on real subclass overrides when names are mangled', () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

            class BaseA {}
            class ParentSub extends BaseA {}
            class ChildSub extends ParentSub {}
            class UnrelatedSub extends BaseA {}

            renameClass(BaseA, 'i');
            renameClass(ParentSub, 'e');
            renameClass(ChildSub, 'e');
            renameClass(UnrelatedSub, 'e');

            factory.Register(BaseA, ParentSub, 'k', 0, true);
            factory.Register(BaseA, ChildSub, 'k', 0, true);
            expect(warnSpy).not.toHaveBeenCalled();

            factory.Register(BaseA, UnrelatedSub, 'k', 0, true);
            const collisionWarnings = warnSpy.mock.calls
                .map((args) => args.map((a) => String(a)).join(' '))
                .filter((line) => line.includes('is registering for base class'));
            expect(collisionWarnings).toHaveLength(1);
        });

        it('does not silently drop distinct unstamped closure subclasses with identical minified source as duplicate copies', () => {
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            class BaseOp {
                public tag = 'base';
            }
            renameClass(BaseOp, 'r');

            const makeClosureSub = (tag: string) => {
                class ClosureSub extends BaseOp {
                    public override tag = tag;
                }
                renameClass(ClosureSub, 'e');
                return ClosureSub;
            };

            const First = makeClosureSub('first');
            const Second = makeClosureSub('second');
            expect(Function.prototype.toString.call(First)).toBe(Function.prototype.toString.call(Second));

            factory.Register(BaseOp, First, 'k', 0, true);
            factory.Register(BaseOp, Second, 'k', 0, true);

            expect(factory.GetAllRegistrations(BaseOp, 'k')).toHaveLength(2);
            expect(factory.CreateInstance<BaseOp>(BaseOp, 'k')?.tag).toBe('second');
        });

        it('re-indexes existing registrations cleanly when a base class is stamped after an earlier registration', () => {
            class LateBase {
                public source = 'base';
            }
            class EarlySub extends LateBase {
                public override source = 'early';
            }
            class LateSub extends LateBase {
                public override source = 'late';
            }
            renameClass(LateBase, 'i');
            renameClass(EarlySub, 'a');
            renameClass(LateSub, 'b');

            // First subclass registers before LateBase is stamped
            factory.Register(LateBase, EarlySub, 'first-key', 0, true);
            expect(factory.GetRegistration(LateBase, 'first-key')?.SubClass).toBe(EarlySub);

            // Later, StampClassName stamps LateBase (e.g., via RegisterClassEx({ baseClassName }))
            StampClassName(LateBase, 'LateBase');
            factory.Register(LateBase, LateSub, 'second-key', 0, true);

            expect(factory.GetRegistration(LateBase, 'first-key')?.SubClass).toBe(EarlySub);
            expect(factory.GetRegistration(LateBase, 'second-key')?.SubClass).toBe(LateSub);
            expect(factory.GetAllRegistrations(LateBase)).toHaveLength(2);
        });

        it('still matches two distinct copies of a base class when both carry the same StampClassName', () => {
            const makeBaseCopy = () => {
                class CrossBundleBase {
                    public id = 'base';
                }
                renameClass(CrossBundleBase, 'x');
                StampClassName(CrossBundleBase, 'CrossBundleBase');
                return CrossBundleBase;
            };

            const BaseCopy1 = makeBaseCopy();
            const BaseCopy2 = makeBaseCopy();
            class SubImpl extends BaseCopy1 {
                public override id = 'sub';
            }

            factory.Register(BaseCopy1, SubImpl, 'shared', 0, true);
            expect(factory.GetRegistration(BaseCopy2, 'shared')?.SubClass).toBe(SubImpl);
        });

        it('tracks fallback warning caps independently per colliding minified base class', () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            class BaseOne {}
            class BaseTwo {}
            renameClass(BaseOne, 'i');
            renameClass(BaseTwo, 'i');

            // Exhaust BaseOne's per-base fallback cap (3 shown + 1 suppression notice)
            for (const key of ['k1', 'k2', 'k3', 'k4']) {
                factory.CreateInstance(BaseOne, key);
            }
            const warningsBeforeBaseTwo = warnSpy.mock.calls.length;
            expect(warningsBeforeBaseTwo).toBe(4);

            // BaseTwo must still emit its own warning despite sharing mangled name 'i'
            factory.CreateInstance(BaseTwo, 'k1');
            expect(warnSpy.mock.calls.length).toBe(warningsBeforeBaseTwo + 1);
        });

        it('keeps IsMemberOverridden cache entries separate when two ancestors share a mangled name', () => {
            class RootBase {
                public compute(): string {
                    return 'root';
                }
            }
            class MiddleBase extends RootBase {
                public override compute(): string {
                    return 'middle';
                }
            }
            class Leaf extends MiddleBase {}

            renameClass(RootBase, 'i');
            renameClass(MiddleBase, 'i');
            renameClass(Leaf, 'e');

            const leaf = new Leaf();
            expect(IsMemberOverridden(leaf, 'compute', RootBase)).toBe(true);
            expect(IsMemberOverridden(leaf, 'compute', MiddleBase)).toBe(false);
        });
    });

    describe('Anonymous and Dual-Copy Classes (Unmangled Mode)', () => {
        it('isolates distinct anonymous base classes even when class names are not mangled', () => {
            expect(AreClassNamesMangled()).toBe(false);
            const factory = new ClassFactory();

            const AnonBaseA = class {};
            const AnonBaseB = class {};
            Object.defineProperty(AnonBaseA, 'name', { value: '', configurable: true });
            Object.defineProperty(AnonBaseB, 'name', { value: '', configurable: true });

            class SubA extends AnonBaseA {}
            class SubB extends AnonBaseB {}

            factory.Register(AnonBaseA, SubA, 'k', 0, true);
            factory.Register(AnonBaseB, SubB, 'k', 0, true);

            expect(factory.GetRegistration(AnonBaseA, 'k')?.SubClass).toBe(SubA);
            expect(factory.GetRegistration(AnonBaseB, 'k')?.SubClass).toBe(SubB);
            expect(AreClassesRelated(AnonBaseA, AnonBaseB)).toBe(false);
        });

        it('still resolves registrations across two distinct physical copies of the same unmangled base class', () => {
            expect(AreClassNamesMangled()).toBe(false);
            const factory = new ClassFactory();

            const makeCopy = () => class DualLoadedBase {};
            const Copy1 = makeCopy();
            const Copy2 = makeCopy();
            expect(Copy1).not.toBe(Copy2);

            class SubOfCopy1 extends Copy1 {}
            factory.Register(Copy1, SubOfCopy1, 'k', 0, true);

            expect(factory.GetRegistration(Copy2, 'k')?.SubClass).toBe(SubOfCopy1);
        });

        it('does not treat unminified esbuild class-expression lowering (_ClassFactory / _ClassFactory2) as mangling', () => {
            try {
                Object.defineProperty(ClassFactory, 'name', { value: '_ClassFactory', configurable: true });
                expect(AreClassNamesMangled()).toBe(false);

                Object.defineProperty(ClassFactory, 'name', { value: '_ClassFactory2', configurable: true });
                expect(AreClassNamesMangled()).toBe(false);
            } finally {
                Object.defineProperty(ClassFactory, 'name', { value: 'ClassFactory', configurable: true });
            }
        });

        it('returns Anonymous (never "extends") for anonymous subclasses and isolates them in ClassFactory and BaseSingleton', () => {
            class Base {}
            const makeAnonSub = (tag: string) =>
                class extends Base {
                    public readonly tag = tag;
                };
            const SubA = makeAnonSub('a');
            const SubB = makeAnonSub('b');

            expect(GetClassName(SubA)).toBe('Anonymous');
            expect(GetClassName(SubB)).toBe('Anonymous');
            expect(ClassNameIdentifiesClass(SubA)).toBe(false);
            expect(GetClassIdentityKey(SubA)).not.toBe(GetClassIdentityKey(SubB));

            const factory = new ClassFactory();
            vi.spyOn(console, 'warn').mockImplementation(() => undefined);
            factory.Register(Base, SubA, 'k', 0, true);
            factory.Register(Base, SubB, 'k', 0, true);
            expect(factory.GetAllRegistrations(Base, 'k')).toHaveLength(2);
            expect((factory.CreateInstance<Base>(Base, 'k') as { tag: string }).tag).toBe('b');

            const makeAnonSingleton = (tag: string) =>
                class extends BaseSingleton<unknown> {
                    public readonly tag = tag;
                    public static Get(): unknown {
                        return super.getInstance();
                    }
                };
            const SA = makeAnonSingleton('sa');
            const SB = makeAnonSingleton('sb');
            expect(SA.Get()).not.toBe(SB.Get());
            expect((SA.Get() as { tag: string }).tag).toBe('sa');
            expect((SB.Get() as { tag: string }).tag).toBe('sb');
            vi.restoreAllMocks();
        });

        it('does not bump stamp version or re-index when StampClassName is called repeatedly with the same name', () => {
            class StableBase {}
            StampClassName(StableBase, 'StableBase');
            const versionAfterFirst = GetClassNameStampVersion();

            StampClassName(StableBase, 'StableBase');
            StampClassName(StableBase, '  StableBase  ');
            expect(GetClassNameStampVersion()).toBe(versionAfterFirst);

            // A genuine rename still bumps the stamp version
            StampClassName(StableBase, 'RenamedBase');
            expect(GetClassNameStampVersion()).toBe(versionAfterFirst + 1);
        });
    });
});
