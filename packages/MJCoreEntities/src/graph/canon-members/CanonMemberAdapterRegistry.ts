import { LogError } from '@memberjunction/core';
import { BaseSingleton, MJGlobal } from '@memberjunction/global';
import { BaseCanonMemberAdapter } from './BaseCanonMemberAdapter';

/** Constructor signature for concrete {@link BaseCanonMemberAdapter} subclasses. */
export type CanonMemberAdapterConstructor = new () => BaseCanonMemberAdapter;

/** Registration entry used to lock a built-in core entity adapter against external override. */
export interface CoreCanonMemberAdapterEntry {
    EntityName: string;
    AdapterClass: CanonMemberAdapterConstructor;
}

/** Diagnostic record describing an unauthorized ClassFactory override of a core entity adapter. */
export interface CoreCanonAdapterOverrideViolation {
    EntityName: string;
    CoreClassName: string;
    RegisteredClassName: string;
    Priority: number;
}

/** Well-known symbol branding the 11 built-in core Canon member adapter classes across module graphs. */
const CORE_CANON_ADAPTER_BRAND = Symbol.for('@memberjunction/core-entities/CoreCanonMemberAdapter');

interface BrandedCanonMemberAdapterConstructor extends CanonMemberAdapterConstructor {
    [CORE_CANON_ADAPTER_BRAND]?: string;
}

/**
 * Stamps a built-in core {@link BaseCanonMemberAdapter} constructor with its canonical entity key so
 * dual-loaded copies of `@memberjunction/core-entities` (e.g. CJS/ESM or separate workspace copies)
 * can be recognized as the same core adapter without weakening external-override protection.
 */
export function MarkCoreCanonMemberAdapter(adapterClass: CanonMemberAdapterConstructor, entityName: string): void {
    Object.defineProperty(adapterClass, CORE_CANON_ADAPTER_BRAND, {
        value: normalizeEntityKey(entityName),
        enumerable: false,
        configurable: false,
        writable: false,
    });
}

/**
 * Singleton registry resolving `@RegisterClass(BaseCanonMemberAdapter, '<Entity Name>')` adapters
 * while protecting built-in core entity keys from being overridden by external packages or Open Apps.
 */
export class CanonMemberAdapterRegistry extends BaseSingleton<CanonMemberAdapterRegistry> {
    private readonly coreAdapters = new Map<string, CoreCanonMemberAdapterEntry>();

    protected constructor() {
        super();
    }

    public static get Instance(): CanonMemberAdapterRegistry {
        return super.getInstance<CanonMemberAdapterRegistry>();
    }

    /**
     * Lock the built-in core entity adapter keys so external `@RegisterClass` or
     * {@link RegisterExternalAdapter} calls cannot replace core `CanonState` semantics.
     */
    public LockCoreAdapters(entries: readonly CoreCanonMemberAdapterEntry[]): void {
        for (const entry of entries) {
            const key = normalizeEntityKey(entry.EntityName);
            const existing = this.coreAdapters.get(key);
            if (existing) {
                if (isEquivalentCoreAdapterClass(existing.AdapterClass, entry.AdapterClass, existing.EntityName)) {
                    // Idempotent no-op for duplicate module-graph loads of the same core adapter;
                    // always preserve the originally locked adapter class.
                    continue;
                }
                throw new Error(
                    `CanonMemberAdapterRegistry: cannot replace locked core adapter for '${existing.EntityName}' ` +
                        `(${existing.AdapterClass.name} -> ${entry.AdapterClass.name}).`,
                );
            }
            this.coreAdapters.set(key, {
                EntityName: entry.EntityName.trim(),
                AdapterClass: entry.AdapterClass,
            });
        }
    }

    /** True when `entityName` refers to one of the built-in core F1 Canon entity kinds. */
    public IsCoreEntityKey(entityName: string): boolean {
        return this.coreAdapters.has(normalizeEntityKey(entityName));
    }

    /** Canonical entity names for all locked core Canon member adapters. */
    public GetCoreEntityNames(): string[] {
        return Array.from(this.coreAdapters.values()).map((e) => e.EntityName);
    }

    /**
     * Register a custom {@link BaseCanonMemberAdapter} for a non-core (e.g., Open App) entity.
     * Throws immediately if `entityName` targets a locked built-in core entity key.
     */
    public RegisterExternalAdapter(
        entityName: string,
        adapterClass: CanonMemberAdapterConstructor,
        priority = 0,
    ): void {
        const trimmed = entityName?.trim();
        if (!trimmed) {
            throw new Error('CanonMemberAdapterRegistry: entityName is required when registering an adapter.');
        }
        const core = this.coreAdapters.get(normalizeEntityKey(trimmed));
        if (core) {
            throw new Error(
                `CanonMemberAdapterRegistry: external code cannot override core Canon member adapter '${core.EntityName}'.`,
            );
        }
        MJGlobal.Instance.ClassFactory.Register(BaseCanonMemberAdapter, adapterClass, trimmed, priority);
    }

    /**
     * Inspect `MJGlobal.Instance.ClassFactory` registrations for {@link BaseCanonMemberAdapter} and
     * report any registration targeting a locked core entity key whose subclass is not the locked
     * core adapter class.
     */
    public GetCoreOverrideViolations(): CoreCanonAdapterOverrideViolation[] {
        const violations: CoreCanonAdapterOverrideViolation[] = [];
        const regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseCanonMemberAdapter);
        for (const reg of regs) {
            if (!reg.Key) {
                continue;
            }
            const core = this.coreAdapters.get(normalizeEntityKey(reg.Key));
            if (!core) {
                continue;
            }
            if (!isEquivalentCoreAdapterClass(core.AdapterClass, reg.SubClass, core.EntityName)) {
                violations.push({
                    EntityName: core.EntityName,
                    CoreClassName: core.AdapterClass.name,
                    RegisteredClassName: typeof reg.SubClass === 'function' ? reg.SubClass.name || 'anonymous' : String(reg.SubClass),
                    Priority: reg.Priority,
                });
            }
        }
        return violations;
    }

    /**
     * Fail loudly if any external registration attempted to override a built-in core entity key in
     * `MJGlobal.Instance.ClassFactory`.
     */
    public AssertNoCoreOverrides(): void {
        const violations = this.GetCoreOverrideViolations();
        if (violations.length > 0) {
            const summary = violations
                .map((v) => `${v.EntityName} (${v.RegisteredClassName} @ priority ${v.Priority} !== ${v.CoreClassName})`)
                .join('; ');
            throw new Error(`CanonMemberAdapterRegistry: unauthorized override of core Canon member adapter(s): ${summary}`);
        }
    }

    /**
     * Resolve the {@link BaseCanonMemberAdapter} for `entityName`, or `null` when the entity kind
     * has no registered adapter.
     *
     * For built-in core entity keys, always returns the locked core adapter even if external code
     * registered a competing subclass on `ClassFactory`.
     */
    public GetAdapter(entityName: string): BaseCanonMemberAdapter | null {
        const trimmed = entityName?.trim();
        if (!trimmed) {
            return null;
        }
        const normalized = normalizeEntityKey(trimmed);
        const core = this.coreAdapters.get(normalized);
        if (core) {
            return this.resolveCoreAdapter(core);
        }
        return this.resolveExternalAdapter(trimmed, normalized);
    }

    /** All entity names currently backed by a registered {@link BaseCanonMemberAdapter}. */
    public GetRegisteredEntityNames(): string[] {
        const names = new Map<string, string>();
        for (const [key, entry] of this.coreAdapters) {
            names.set(key, entry.EntityName);
        }
        for (const reg of MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseCanonMemberAdapter)) {
            if (reg.Key) {
                const key = normalizeEntityKey(reg.Key);
                if (!names.has(key)) {
                    names.set(key, reg.Key.trim());
                }
            }
        }
        return Array.from(names.values());
    }

    private resolveCoreAdapter(core: CoreCanonMemberAdapterEntry): BaseCanonMemberAdapter {
        const factory = MJGlobal.Instance.ClassFactory;
        const reg = factory.GetRegistration(BaseCanonMemberAdapter, core.EntityName);
        if (reg && !isEquivalentCoreAdapterClass(core.AdapterClass, reg.SubClass, core.EntityName)) {
            const offendingName = typeof reg.SubClass === 'function' ? reg.SubClass.name || 'unknown' : String(reg.SubClass);
            LogError(
                `CanonMemberAdapterRegistry: blocked external override '${offendingName}' for core entity ` +
                    `'${core.EntityName}'; falling back to '${core.AdapterClass.name}'.`,
            );
            return new core.AdapterClass();
        }
        if (reg && reg.SubClass === core.AdapterClass) {
            try {
                const resolved = factory.TryCreateInstance<BaseCanonMemberAdapter>(BaseCanonMemberAdapter, core.EntityName);
                if (resolved.Resolved && resolved.Instance instanceof core.AdapterClass) {
                    return resolved.Instance;
                }
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`CanonMemberAdapterRegistry: creating core adapter '${core.EntityName}' threw; instantiating directly: ${msg}`);
            }
        }
        return new core.AdapterClass();
    }

    private resolveExternalAdapter(trimmed: string, normalized: string): BaseCanonMemberAdapter | null {
        const factory = MJGlobal.Instance.ClassFactory;
        let lookupKey: string | null = null;
        if (factory.GetRegistration(BaseCanonMemberAdapter, trimmed)) {
            lookupKey = trimmed;
        } else {
            let bestPriority = -Infinity;
            for (const reg of factory.GetAllRegistrations(BaseCanonMemberAdapter)) {
                if (reg.Key && normalizeEntityKey(reg.Key) === normalized && reg.Priority >= bestPriority) {
                    bestPriority = reg.Priority;
                    lookupKey = reg.Key;
                }
            }
        }
        if (!lookupKey) {
            return null;
        }
        try {
            const result = factory.TryCreateInstance<BaseCanonMemberAdapter>(BaseCanonMemberAdapter, lookupKey);
            return result.Resolved ? result.Instance : null;
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`CanonMemberAdapterRegistry: creating adapter for '${lookupKey}' threw; ignoring: ${msg}`);
            return null;
        }
    }
}

function normalizeEntityKey(entityName: string): string {
    return entityName.trim().toLowerCase();
}

/**
 * Returns true when `candidate` is either the exact locked core adapter constructor or a
 * dual-loaded duplicate copy of the same built-in core adapter from a second module graph
 * (e.g. CJS/ESM or multiple installed copies of `@memberjunction/core-entities`).
 *
 * Mirrors `ClassFactory.isDuplicateCopy`: rejects genuine subclasses that reuse the parent's
 * class name, and rejects external classes that merely share a class name without matching
 * compiled source or the internal core adapter brand for the same entity key.
 */
function isEquivalentCoreAdapterClass(
    locked: CanonMemberAdapterConstructor,
    candidate: unknown,
    entityName: string,
): boolean {
    if (candidate === locked) {
        return true;
    }
    if (typeof candidate !== 'function') {
        return false;
    }
    if (!locked.name || candidate.name !== locked.name) {
        return false;
    }
    if (Object.getPrototypeOf(candidate) === locked || Object.getPrototypeOf(locked) === candidate) {
        return false;
    }
    const expectedKey = normalizeEntityKey(entityName);
    const lockedBrand = getOwnCoreAdapterBrand(locked);
    const candidateBrand = getOwnCoreAdapterBrand(candidate);
    if (lockedBrand === expectedKey && candidateBrand === expectedKey) {
        return true;
    }
    return Function.prototype.toString.call(candidate) === Function.prototype.toString.call(locked);
}

function getOwnCoreAdapterBrand(ctor: Function): string | undefined {
    if (!Object.prototype.hasOwnProperty.call(ctor, CORE_CANON_ADAPTER_BRAND)) {
        return undefined;
    }
    return (ctor as BrandedCanonMemberAdapterConstructor)[CORE_CANON_ADAPTER_BRAND];
}
