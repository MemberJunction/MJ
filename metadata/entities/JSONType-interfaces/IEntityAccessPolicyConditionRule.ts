/**
 * Structured field-predicate rule evaluated safely without arbitrary SQL expressions
 * inside Tier-1 access projection triggers and hierarchy closure conditions.
 *
 * This file is the JSONType source. `EntityField.JSONTypeDefinition` stores it verbatim
 * and CodeGen emits it inline, so it cannot import another file.
 */
export interface IEntityAccessPolicyConditionRule {
    /** Physical non-virtual column on `SourceEntityID`. */
    Field: string;
    /** Comparison operator compiled deterministically into SQL. */
    Op: '=' | '<>' | 'IN' | 'NOT IN' | 'IS NULL' | 'IS NOT NULL';
    /** Typed scalar literals only (never expressions, identifiers, or subqueries). */
    Values?: Array<string | number | boolean>;
}
