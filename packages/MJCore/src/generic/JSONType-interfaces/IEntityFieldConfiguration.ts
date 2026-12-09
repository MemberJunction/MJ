/**
 * AUTO-COPIED FROM metadata/entities/JSONType-interfaces/IEntityFieldConfiguration.ts
 * DO NOT EDIT DIRECTLY. Run `pnpm run build` in MJCore to refresh.
 */

/**
 * Optional per-field configuration bag.
 *
 * Stored as JSON in `MJ: Entity Fields.Configuration`. CodeGen emits a
 * typed `ConfigurationObject` accessor on `MJEntityFieldEntity` that
 * returns `IEntityFieldConfiguration | null`.
 */
export interface IEntityFieldConfiguration {
    /**
     * Hierarchy and tree structure configuration for self-referencing foreign keys.
     */
    Hierarchy?: IEntityFieldHierarchyConfig;

    /**
     * Record cloning configuration for this field.
     * @see plans/record-cloning/README.md §4.3
     */
    Clone?: IEntityFieldCloneConfiguration;
}

/**
 * Structured field-predicate rule evaluated safely without arbitrary SQL expressions
 * inside Tier-1 access projection triggers and hierarchy closure conditions.
 */
export interface EntityAccessPolicyConditionRule {
    /** Physical non-virtual column on the target or source entity. */
    Field: string;
    /** Comparison operator compiled deterministically into SQL. */
    Op: '=' | '<>' | 'IN' | 'NOT IN' | 'IS NULL' | 'IS NOT NULL';
    /** Typed scalar literals only (never expressions, identifiers, or subqueries). */
    Values?: Array<string | number | boolean>;
}

/**
 * Hierarchy options to explicitly declare recursive tree hierarchies.
 */
export interface IEntityFieldHierarchyConfig {
    /**
     * When true, declares this self-referencing foreign key as an intentional tree hierarchy.
     */
    IsHierarchy?: boolean;

    /**
     * Optional custom maximum recursion depth guard (defaults to 100).
     */
    MaxDepth?: number;

    /**
     * When true, CodeGen / `mj rls reconcile` generates dual-DB cycle-safe triggers
     * maintaining `__mj.RecordHierarchyClosure`.
     */
    MaintainClosure?: boolean;

    /**
     * Optional BIT column on the entity (e.g., `'InheritsMembership'`) gating ancestor edge propagation.
     */
    ClosureInheritanceColumn?: string;

    /**
     * Optional structured predicate (`Field` op literal, e.g., `{ Field: 'Visibility', Op: '<>', Values: ['Private'] }`)
     * suppressing `Depth > 0` ancestor edges for private children while preserving their `Depth = 0` self-row.
     */
    ClosureInheritanceCondition?: EntityAccessPolicyConditionRule;

    /**
     * Closure `InheritanceScope` emitted into `RecordHierarchyClosure` (defaults to `'Default'`).
     */
    ClosureInheritanceScope?: 'Default' | 'Membership' | 'Reporting' | 'Containment';

    /**
     * Hard closure recursion bound enforced by triggers (`1..32`, defaults to `32`).
     */
    MaxClosureDepth?: number;
}

/**
 * Record cloning configuration for an entity field.
 * @see plans/record-cloning/README.md §4.3
 */
export interface IEntityFieldCloneConfiguration {
    /** Copy (default) | Reset (column default, or Value) | Suffix (naming template) | Prompt | Ownership | ServerAllocated | Remap (FK inside the set → new key) | RemapJSON | Transform */
    Policy?: 'Copy' | 'Reset' | 'Suffix' | 'Prompt' | 'Ownership' | 'ServerAllocated' | 'Remap' | 'RemapJSON' | 'Transform';
    Value?: unknown;
    JsonRemap?: IJsonRemapSpec[];
    Transform?: unknown;
}

export interface IJsonRemapSpec {
    /** Path selector: dot segments and [*] for arrays, e.g. 'layout.content[*].componentState.config.viewId'. */
    Path: string;
    /** remap = rewrite via key map when the target is in the clone set, else per OnMissing; reuse = leave; regenerate = new UUID; null = set null; drop = remove element/key. */
    Mode: 'remap' | 'reuse' | 'regenerate' | 'null' | 'drop';
    /** Entity the ID refers to, for remap. */
    TargetEntityName?: string;
    /** For remap when the referenced record was not cloned: reuse the original (default) or drop the element and count it. */
    OnMissing?: 'reuse' | 'drop';
    /** Remove arrays and objects left empty by a drop. Default true. */
    CleanEmptyContainers?: boolean;
}

