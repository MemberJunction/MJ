/**
 * Persisted filter configuration for a User View.
 *
 * Stored in the `FilterState` column of the `User Views` entity. Represents a
 * composite filter tree where each node is a leaf condition (`field` + `operator`
 * + `value`), a nested group (`logic` + `filters`), a related-entity existence
 * predicate (`related` + `quantifier` + `where`), or a list-membership predicate
 * (`list` + `quantifier`). The default empty state is `{ "logic": "and", "filters": [] }`.
 *
 * The runtime class `ViewFilterInfo` in MJUserViewEntityExtended transforms `logic`
 * into a `logicOperator` enum. This interface represents the raw serialized form.
 */
export interface IFilterState {
    /** Logic operator combining child filters */
    logic: 'and' | 'or';
    /** Child filter nodes */
    filters: IFilterItem[];
}

/** Typed rolling-date value resolved in UTC calendar days at runtime. */
export interface IRelativeDateValue {
    /** Direction relative to the current UTC date */
    relative: 'last' | 'next';
    /** Positive integer number of units (1..3650 for days) */
    amount: number;
    /** Calendar unit */
    unit: 'days';
}

/** Portable natural-name relationship reference for a related-entity filter node. */
export interface IRelatedFilterReference {
    /** Traversal kind: reverse 1:N / IS-A, forward N:1 / soft FK, or polymorphic EntityIDFieldName */
    kind: 'reverse' | 'forward' | 'polymorphic';
    /** Target entity name (required for reverse and polymorphic; optional verification for forward) */
    relatedEntity?: string;
    /** Foreign-key column on `relatedEntity` (reverse) */
    joinField?: string;
    /** Optional key column on parent entity (reverse; defaults to single PK) */
    entityKeyField?: string;
    /** Foreign-key or soft-FK column on current entity (forward) */
    field?: string;
    /** Polymorphic entity-ID column on `relatedEntity` (polymorphic) */
    entityIdField?: string;
    /** Polymorphic record-ID column on `relatedEntity` declaring `EntityIDFieldName` */
    recordIdField?: string;
}

/** Reference to an `MJ: Lists` record for a list-membership filter node. */
export interface IListFilterReference {
    /** Target `MJ: Lists.ID` UUID */
    listId: string;
}

/**
 * A single node in the {@link IFilterState} filter tree — a leaf condition,
 * nested composite group, related-entity existence predicate, or list-membership predicate.
 */
export interface IFilterItem {
    /** Field name (leaf conditions) */
    field?: string;
    /** Comparison operator (leaf conditions) — e.g. 'eq', 'contains', 'isnull' */
    operator?: string;
    /** Value to compare against (leaf conditions) */
    value?: string | number | boolean | null | IRelativeDateValue | Array<string | number | boolean | IRelativeDateValue | null>;
    /** Logic operator for nested composite groups */
    logic?: 'and' | 'or';
    /** Nested filter nodes (composite groups) */
    filters?: IFilterItem[];
    /** Related-entity traversal reference (related-entity existence nodes) */
    related?: IRelatedFilterReference;
    /** Existence quantifier (`'any'` = EXISTS, `'none'` = NOT EXISTS) for related and list nodes */
    quantifier?: 'any' | 'none';
    /** Nested filter tree evaluated against a single related row */
    where?: IFilterState;
    /** List reference for list-membership nodes */
    list?: IListFilterReference;
}
