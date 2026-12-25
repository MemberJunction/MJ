import { FilterByUUIDs, GeneratePluralName, IndexByUUID, ValidationErrorInfo, ValidationErrorType } from '@memberjunction/global';
import { EntityFieldInfo, EntityInfo } from './entityInfo';
import { UserInfo } from './securityInfo';
import { SaveErrorMessageForUser, StripExecutedSQL } from './constraintErrorRedaction';
import type { BaseEntityResult } from './baseEntity';

/**
 * Which kind of database constraint a write broke:
 * - `unique`: a unique key, unique index or primary key already holds these values.
 * - `referenced`: the row being deleted (or whose key is being changed) is still referenced by
 *   a foreign key in another row.
 * - `missing-reference`: the row being written refers, through a foreign key, to a row that does
 *   not exist.
 */
export type ConstraintViolationKind = 'unique' | 'referenced' | 'missing-reference';

/**
 * What a database constraint error says, read from the error message. SQL Server and PostgreSQL
 * name different things in their messages, so any part may be null.
 */
export interface ConstraintViolation {
    Kind: ConstraintViolationKind;
    /** The violated constraint or unique index. */
    ConstraintName: string | null;
    /** True when SQL Server reports a primary-key violation, which matches no unique key set. */
    IsPrimaryKey: boolean;
    /** The table holding the violated unique key, when the message names it (SQL Server). */
    Table: string | null;
    /** The table holding the foreign key, schema-qualified on SQL Server, bare on PostgreSQL. */
    ReferencingTable: string | null;
    /** The foreign-key column in {@link ReferencingTable}, when the message names it (SQL Server). */
    ReferencingColumn: string | null;
    /** The table the foreign key points at, when the message names it. */
    ReferencedTable: string | null;
}

/**
 * What a caller may know, in typed form, about the database constraint a failed save or delete
 * broke: its kind, and the entity and field names involved where metadata identifies them and
 * field-level security lets the caller see them. It carries exactly what the caller-facing message
 * says and nothing more: never the constraint's name, a value, or SQL.
 *
 * Code that reacts to a constraint violation (treating a concurrent insert as "already done", say)
 * checks this rather than the message text, which is written for people and may change.
 */
export interface WriteConstraintViolation {
    Kind: ConstraintViolationKind;
    /** The entity whose save or delete broke the constraint. */
    EntityName: string;
    /**
     * Fields of {@link EntityName} the constraint covers: the key fields of a `unique` violation, or
     * the foreign-key field of a `missing-reference` one. Empty for `referenced`, when the fields
     * cannot be identified, and when field-level security hides any of them from the caller.
     */
    FieldNames: string[];
    /**
     * The other entity involved: for `referenced`, the entity whose records still point at this one;
     * for `missing-reference`, the entity the missing record belongs to. Null when it is unknown or
     * the message does not name it.
     */
    RelatedEntityName: string | null;
}

/** Anything that says whether the database refused a write on security grounds, such as a `BaseEntityResult`. */
export interface AccessDeniedCarrier {
    AccessDenied?: boolean;
}

/** Anything that carries a {@link WriteConstraintViolation}, such as a `BaseEntityResult`. */
export interface ConstraintViolationCarrier {
    ConstraintViolation?: WriteConstraintViolation | null;
}

/** A failure message a caller may see, plus the fields it concerns (for a form to highlight). */
export interface CallerSafeWriteError {
    Message: string;
    /** One entry per field the failure concerns; empty when it concerns no particular field. */
    Errors: ValidationErrorInfo[];
    /** The constraint the write broke, when the failure was a unique-key or foreign-key violation. */
    Violation: WriteConstraintViolation | null;
}

/** What a failed save or delete needs to be described to its caller. */
export interface WriteErrorContext {
    /** The entity that was being saved or deleted. */
    EntityInfo: EntityInfo;
    /** The caller; field-level security decides whether field names may be shown. */
    User: UserInfo | undefined;
    Operation: 'save' | 'delete';
    /** Every entity in the metadata, used to find the entity that holds a foreign key. */
    Entities: readonly EntityInfo[];
    /**
     * True when the error is a transaction group's failure, which the group hands to every item in
     * it. A constraint violation is then described only to the item whose entity it concerns; the
     * others are told their change was rolled back (see {@link TRANSACTION_ROLLED_BACK_MESSAGE}).
     */
    SharedFailure?: boolean;
}

/** The caller message for a unique violation that matches no key set the metadata knows. */
export const GENERIC_UNIQUE_VIOLATION_MESSAGE = 'A record with these values already exists.';
/** The caller message for a foreign key pointing at a row that does not exist. */
export const GENERIC_MISSING_REFERENCE_MESSAGE = 'One of the values refers to a record that does not exist.';
/**
 * The caller message for an item of a failed transaction group when the group failed on a
 * constraint that concerns a different item.
 */
export const TRANSACTION_ROLLED_BACK_MESSAGE = 'This change was rolled back because another change in the same transaction failed.';

/**
 * The message (and field errors) a caller sees when a save or delete fails.
 *
 * A unique-key or foreign-key violation becomes a plain sentence built from metadata (entity and
 * field display names), with none of the database's wording, object names or values. Anything else
 * is the database's message without the executed SQL, redacted for field-level security as
 * {@link SaveErrorMessageForUser} describes. The original message belongs in the server log; this
 * function does not log it.
 */
export function WriteErrorForCaller(message: string, context: WriteErrorContext): CallerSafeWriteError {
    // Parsed without the executed SQL, so values in the statement (or in the audit-trail JSON it
    // writes) that happen to contain a database's wording cannot pass for the real error.
    const violation = ParseConstraintViolation(StripExecutedSQL(message));
    if (!violation) {
        return { Message: SaveErrorMessageForUser(message, context.EntityInfo, context.User), Errors: [], Violation: null };
    }
    if (context.SharedFailure && !violationConcernsEntity(violation, context)) {
        return { Message: TRANSACTION_ROLLED_BACK_MESSAGE, Errors: [], Violation: null };
    }
    return DescribeConstraintViolation(violation, context);
}

/**
 * Records a failed save or delete on `result` in the form its caller may see (see
 * {@link WriteErrorForCaller}): sets `Message`, the typed `ConstraintViolation` (null when the
 * failure was no key violation) and, when the failure concerns particular fields, `Errors`. The
 * caller of this function logs the original error.
 */
export function ApplyCallerSafeWriteFailure(result: BaseEntityResult, error: unknown, context: WriteErrorContext): void {
    let message = String(error);
    if (typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string') {
        message = error.message;
    }
    const safe = WriteErrorForCaller(message, context);
    result.Message = safe.Message;
    result.ConstraintViolation = safe.Violation;
    // Not claimed for a transaction group's other items: the refusal belongs to one of them, and
    // nothing in the message says which.
    result.AccessDenied = !context.SharedFailure && ParseAccessDenied(StripExecutedSQL(message));
    if (safe.Errors.length > 0) {
        result.Errors = safe.Errors;
        result.MessageIncludesErrors = true;
    }
}

/**
 * True when a failed save or delete broke a database constraint, of the given kind when one is
 * passed. Reads the result's typed `ConstraintViolation`, never its message.
 *
 * @param result - Usually an entity's `LatestResult`.
 * @param kind - The kind to look for; any kind when omitted.
 */
export function IsConstraintViolation(result: ConstraintViolationCarrier | null | undefined, kind?: ConstraintViolationKind): boolean {
    const violation = result?.ConstraintViolation;
    return !!violation && (kind === undefined || violation.Kind === kind);
}

/**
 * True when a failed save broke a unique key, primary key or unique index: a record with the same
 * key values already exists (for example because a concurrent request inserted it first).
 */
export function IsUniqueViolation(result: ConstraintViolationCarrier | null | undefined): boolean {
    return IsConstraintViolation(result, 'unique');
}

/**
 * True when the DATABASE refused a failed save or delete on security grounds: a row-level security
 * policy, or a permission the connection's login does not hold. The same write gets the same answer
 * until somebody changes the policy or the grant, so a caller that retries should stop. Reads the
 * result's typed `AccessDenied`, never its message.
 *
 * @param result - Usually an entity's `LatestResult`.
 */
export function IsAccessDenied(result: AccessDeniedCarrier | null | undefined): boolean {
    return result?.AccessDenied === true;
}

const CONSTRAINT_VIOLATION_KINDS: readonly ConstraintViolationKind[] = ['unique', 'referenced', 'missing-reference'];

/**
 * Rebuilds a {@link WriteConstraintViolation} from data that crossed a wire (a GraphQL error's
 * extensions, a serialized result), or null when the value is absent or not of that shape.
 */
export function ReadConstraintViolation(value: unknown): WriteConstraintViolation | null {
    if (typeof value !== 'object' || value === null) {
        return null;
    }
    const candidate = value as Partial<Record<keyof WriteConstraintViolation, unknown>>;
    const kind = CONSTRAINT_VIOLATION_KINDS.find((k) => k === candidate.Kind);
    if (!kind || typeof candidate.EntityName !== 'string') {
        return null;
    }
    const fieldNames = Array.isArray(candidate.FieldNames) ? candidate.FieldNames.filter((f): f is string => typeof f === 'string') : [];
    const related = typeof candidate.RelatedEntityName === 'string' ? candidate.RelatedEntityName : null;
    return { Kind: kind, EntityName: candidate.EntityName, FieldNames: fieldNames, RelatedEntityName: related };
}

/**
 * Reads a unique-key or foreign-key violation out of a SQL Server or PostgreSQL error message.
 * Returns null for any other message, including other constraint errors (check, not-null).
 */
export function ParseConstraintViolation(message: string): ConstraintViolation | null {
    if (!message) {
        return null;
    }
    return parseSQLServerUnique(message)
        ?? parseSQLServerForeignKey(message)
        ?? parsePostgreSQLUnique(message)
        ?? parsePostgreSQLForeignKey(message);
}

/**
 * The wording SQL Server and PostgreSQL use when security refuses a statement.
 * - SQL Server 33504: `… has a block predicate that conflicts with this operation.`
 * - SQL Server 229 / 230: `The INSERT permission was denied on the object 'X' …` / `… on the column 'C' …`
 * - PostgreSQL 42501: `new row violates row-level security policy …` / `permission denied for table X`
 */
const ACCESS_DENIED_WORDING: readonly string[] = [
    ' has a block predicate that conflicts with this operation',
    ' permission was denied on the ',
    'violates row-level security policy',
    'permission denied for ',
];

/** True when a SQL Server or PostgreSQL error message says security refused the statement. */
export function ParseAccessDenied(message: string): boolean {
    return !!message && ACCESS_DENIED_WORDING.some((wording) => message.includes(wording));
}

/** The caller-facing description of a parsed violation. */
export function DescribeConstraintViolation(violation: ConstraintViolation, context: WriteErrorContext): CallerSafeWriteError {
    switch (violation.Kind) {
        case 'unique':
            return describeUniqueViolation(violation, context);
        case 'referenced':
            return describeReferencedViolation(violation, context);
        case 'missing-reference':
            return describeMissingReference(violation, context);
        default:
            return { Message: GENERIC_UNIQUE_VIOLATION_MESSAGE, Errors: [], Violation: null };
    }
}

/**
 * The singular form of an entity's display name ("Users" → "User", "User Roles" → "User Role"),
 * or null when it cannot be worked out reliably. A candidate is accepted only when pluralizing it
 * gives back the display name exactly; a name that does not pluralize to itself is taken to be
 * singular already.
 */
export function SingularEntityDisplayName(entityInfo: EntityInfo): string | null {
    const name = entityInfo?.DisplayNameOrName?.trim();
    if (!name) {
        return null;
    }
    for (const candidate of singularCandidates(name)) {
        if (GeneratePluralName(candidate) === name) {
            return candidate;
        }
    }
    return GeneratePluralName(name) !== name ? name : null;
}

function singularCandidates(name: string): string[] {
    const candidates: string[] = [];
    if (name.endsWith('ies')) {
        candidates.push(name.slice(0, -3) + 'y');
    }
    if (name.endsWith('es')) {
        candidates.push(name.slice(0, -2));
    }
    if (name.endsWith('s')) {
        candidates.push(name.slice(0, -1));
    }
    return candidates;
}

// ---------------------------------------------------------------------------------------------
// Parsing. Every scan is `indexOf` plus a read up to a fixed closing quote, so its cost is linear
// in the message length whatever the message holds.
// ---------------------------------------------------------------------------------------------

/** The text between the quote at `at` (`'` or `"`) and the next matching quote; null when absent. */
function readQuoted(message: string, at: number): string | null {
    const quote = message[at];
    if (quote !== "'" && quote !== '"') {
        return null;
    }
    const end = message.indexOf(quote, at + 1);
    return end > at ? message.slice(at + 1, end) : null;
}

/** The quoted text straight after the first `marker` in the message; null when absent. */
function quotedAfter(message: string, marker: string, from = 0): string | null {
    const markerAt = message.indexOf(marker, from);
    return markerAt < 0 ? null : readQuoted(message, markerAt + marker.length);
}

function violation(kind: ConstraintViolationKind, constraintName: string | null, parts: Partial<ConstraintViolation> = {}): ConstraintViolation {
    return {
        Kind: kind,
        ConstraintName: constraintName,
        IsPrimaryKey: false,
        Table: null,
        ReferencingTable: null,
        ReferencingColumn: null,
        ReferencedTable: null,
        ...parts,
    };
}

/** SQL Server 2627 (unique / primary key constraint) and 2601 (unique index). */
function parseSQLServerUnique(message: string): ConstraintViolation | null {
    // 2627: `… Cannot insert duplicate key in object 'schema.table'. …`
    const constraintTable = quotedAfter(message, 'Cannot insert duplicate key in object ');
    const uniqueKey = quotedAfter(message, 'Violation of UNIQUE KEY constraint ');
    if (uniqueKey !== null) {
        return violation('unique', uniqueKey, { Table: constraintTable });
    }
    const primaryKey = quotedAfter(message, 'Violation of PRIMARY KEY constraint ');
    if (primaryKey !== null) {
        return violation('unique', primaryKey, { IsPrimaryKey: true, Table: constraintTable });
    }
    // 2601: `Cannot insert duplicate key row in object 'schema.table' with unique index 'name'. …`
    const indexTable = quotedAfter(message, 'Cannot insert duplicate key row in object ');
    if (indexTable !== null) {
        return violation('unique', quotedAfter(message, ' with unique index '), { Table: indexTable });
    }
    return null;
}

/**
 * SQL Server 547 for a foreign key, in both directions:
 * `The DELETE statement conflicted with the REFERENCE constraint "FK". The conflict occurred in
 * database "D", table "s.Child", column 'ParentID'.` names the referencing table; `The INSERT
 * statement conflicted with the FOREIGN KEY constraint "FK". … table "s.Parent", column 'ID'.`
 * names the referenced one. 547 for a CHECK constraint is not matched.
 */
function parseSQLServerForeignKey(message: string): ConstraintViolation | null {
    const conflictAt = message.indexOf(' statement conflicted with the ');
    if (conflictAt < 0) {
        return null;
    }
    const table = quotedAfter(message, ', table ', conflictAt);
    const column = quotedAfter(message, ', column ', conflictAt);
    const referencedBy = quotedAfter(message, 'REFERENCE constraint ', conflictAt);
    if (referencedBy !== null) {
        return violation('referenced', referencedBy, { ReferencingTable: table, ReferencingColumn: column });
    }
    const foreignKey = quotedAfter(message, 'FOREIGN KEY constraint ', conflictAt)
        ?? quotedAfter(message, 'FOREIGN KEY SAME TABLE constraint ', conflictAt);
    if (foreignKey !== null) {
        return violation('missing-reference', foreignKey, { ReferencedTable: table });
    }
    return null;
}

/** PostgreSQL 23505: `duplicate key value violates unique constraint "name"`. */
function parsePostgreSQLUnique(message: string): ConstraintViolation | null {
    const name = quotedAfter(message, 'duplicate key value violates unique constraint ');
    return name === null ? null : violation('unique', name);
}

/**
 * PostgreSQL 23503, in both directions:
 * `update or delete on table "Parent" violates foreign key constraint "fk" on table "Child"` and
 * `insert or update on table "Child" violates foreign key constraint "fk"` (whose detail, when
 * present, adds `is not present in table "Parent"`).
 */
function parsePostgreSQLForeignKey(message: string): ConstraintViolation | null {
    const fkMarker = ' violates foreign key constraint ';
    const fkAt = message.indexOf(fkMarker);
    if (fkAt < 0) {
        return null;
    }
    const nameAt = fkAt + fkMarker.length;
    const name = readQuoted(message, nameAt);
    if (message.includes('update or delete on table ')) {
        // The referencing table follows the quoted constraint name: `"fk" on table "Child"`.
        const afterName = name === null ? nameAt : nameAt + name.length + 2;
        return violation('referenced', name, {
            ReferencedTable: quotedAfter(message, 'update or delete on table '),
            ReferencingTable: quotedAfter(message, ' on table ', afterName),
        });
    }
    return violation('missing-reference', name, {
        ReferencingTable: quotedAfter(message, 'insert or update on table '),
        ReferencedTable: quotedAfter(message, 'is not present in table '),
    });
}

// ---------------------------------------------------------------------------------------------
// Describing.
// ---------------------------------------------------------------------------------------------

function describeUniqueViolation(v: ConstraintViolation, context: WriteErrorContext): CallerSafeWriteError {
    const entity = context.EntityInfo;
    const fields = uniqueKeyFields(v, entity);
    if (!fields || fieldsHiddenFromCaller(fields, context)) {
        return { Message: GENERIC_UNIQUE_VIOLATION_MESSAGE, Errors: [], Violation: typedViolation('unique', context) };
    }
    const label = joinFieldLabels(fields);
    const noun = SingularEntityDisplayName(entity);
    const message = noun
        ? `${indefiniteArticle(noun)} ${noun} with this ${label} already exists.`
        : `A record with this ${label} already exists in ${entity.DisplayNameOrName}.`;
    return {
        Message: message,
        Errors: fields.map((f) => fieldError(f, message)),
        Violation: typedViolation('unique', context, fields),
    };
}

function describeReferencedViolation(v: ConstraintViolation, context: WriteErrorContext): CallerSafeWriteError {
    const noun = SingularEntityDisplayName(context.EntityInfo) ?? 'record';
    const action = context.Operation === 'delete' ? "can't be deleted" : "can't be changed";
    const reference = findReferencingField(v, context);
    let where = '';
    if (reference) {
        const via = reference.Field ? ` via ${reference.Field.DisplayNameOrName}` : '';
        where = ` (${reference.Entity.DisplayNameOrName}${via})`;
    }
    return {
        Message: `This ${noun} ${action} because other records still reference it${where}.`,
        Errors: [],
        Violation: typedViolation('referenced', context, [], reference?.Entity ?? null),
    };
}

function describeMissingReference(v: ConstraintViolation, context: WriteErrorContext): CallerSafeWriteError {
    const target = findForeignKeyField(v, context);
    if (!target || fieldsHiddenFromCaller([target.Field], context)) {
        return { Message: GENERIC_MISSING_REFERENCE_MESSAGE, Errors: [], Violation: typedViolation('missing-reference', context) };
    }
    const message = `${target.Field.DisplayNameOrName} refers to a record that does not exist in ${target.Entity.DisplayNameOrName}.`;
    return {
        Message: message,
        Errors: [fieldError(target.Field, message)],
        Violation: typedViolation('missing-reference', context, [target.Field], target.Entity),
    };
}

/** The typed form of a described violation; it names only what the sentence names. */
function typedViolation(
    kind: ConstraintViolationKind,
    context: WriteErrorContext,
    fields: readonly EntityFieldInfo[] = [],
    related: EntityInfo | null = null,
): WriteConstraintViolation {
    return {
        Kind: kind,
        EntityName: context.EntityInfo.Name,
        FieldNames: fields.map((f) => f.Name),
        RelatedEntityName: related?.Name ?? null,
    };
}

// ---------------------------------------------------------------------------------------------
// Which item of a failed transaction group a violation concerns. A group hands its one error to
// every item; the message names a table (or constraint), which belongs to one of them. When the
// message does not say enough to tell, the answer is "it may concern this item".
// ---------------------------------------------------------------------------------------------

function violationConcernsEntity(v: ConstraintViolation, context: WriteErrorContext): boolean {
    // A save also writes the tables of the entity's IS-A ancestors.
    const owners = [context.EntityInfo, ...(context.EntityInfo.ParentChain ?? [])];
    switch (v.Kind) {
        case 'unique':
            return uniqueViolationConcerns(v, owners, context.Entities);
        case 'referenced':
            return referencedViolationConcerns(v, owners, context.Entities);
        case 'missing-reference':
            return missingReferenceConcerns(v, owners, context.Entities);
        default:
            return true;
    }
}

function uniqueViolationConcerns(v: ConstraintViolation, owners: readonly EntityInfo[], entities: readonly EntityInfo[]): boolean {
    if (v.Table) {
        return tableConcerns(v.Table, owners, entities);
    }
    // PostgreSQL names only the constraint: the item whose entity declares that key.
    const declaresKey = (e: EntityInfo): boolean => (e.UniqueKeySets ?? []).some((k) => namesEqual(k.Name, v.ConstraintName));
    if (owners.some(declaresKey)) {
        return true;
    }
    return !entities.some(declaresKey);
}

/** True when `table` belongs to one of the owners, or to no entity the metadata knows (unknown). */
function tableConcerns(table: string, owners: readonly EntityInfo[], entities: readonly EntityInfo[]): boolean {
    if (owners.some((o) => tableIsEntity(table, o))) {
        return true;
    }
    return !entities.some((e) => tableIsEntity(table, e));
}

/** The row being deleted (or re-keyed) is still referenced: is it a row of this item's entity? */
function referencedViolationConcerns(v: ConstraintViolation, owners: readonly EntityInfo[], entities: readonly EntityInfo[]): boolean {
    if (v.ReferencedTable) {
        return tableConcerns(v.ReferencedTable, owners, entities);
    }
    // SQL Server names only the referencing table and column: does that column point at this entity?
    const holders = entitiesForTable(v.ReferencingTable, entities);
    if (holders.length === 0) {
        return true;
    }
    const ownerIDs = owners.map((o) => o.ID);
    return holders.some((holder) => {
        const column = v.ReferencingColumn ? findField(holder, v.ReferencingColumn) : null;
        if (v.ReferencingColumn && !column) {
            return true;
        }
        return FilterByUUIDs(column ? [column] : holder.Fields, ownerIDs, (f) => f.RelatedEntityID).length > 0;
    });
}

/** The row being written points at a missing row: is it a row of this item's entity? */
function missingReferenceConcerns(v: ConstraintViolation, owners: readonly EntityInfo[], entities: readonly EntityInfo[]): boolean {
    if (v.ReferencingTable) {
        return tableConcerns(v.ReferencingTable, owners, entities);
    }
    // SQL Server names only the referenced table: does this entity have a foreign key to it?
    const targets = entitiesForTable(v.ReferencedTable, entities);
    if (targets.length === 0) {
        return true;
    }
    const targetIDs = targets.map((t) => t.ID);
    return owners.some((o) => FilterByUUIDs(o.Fields, targetIDs, (f) => f.RelatedEntityID).length > 0);
}

/**
 * The fields of the violated key: the primary key for a primary-key violation, otherwise the
 * unique key set (of this entity or an IS-A ancestor, whose table a save also writes) whose name
 * matches the constraint. Null when no key set matches or a key field is missing from the entity.
 */
function uniqueKeyFields(v: ConstraintViolation, entity: EntityInfo): EntityFieldInfo[] | null {
    if (v.IsPrimaryKey) {
        return entity.PrimaryKeys.length > 0 ? entity.PrimaryKeys : null;
    }
    if (!v.ConstraintName) {
        return null;
    }
    for (const owner of [entity, ...entity.ParentChain]) {
        const key = (owner.UniqueKeySets ?? []).find((k) => namesEqual(k.Name, v.ConstraintName));
        if (key) {
            const fields = key.FieldNamesArray.map((name) => findField(entity, name) ?? findField(owner, name));
            return fields.length > 0 && fields.every((f): f is EntityFieldInfo => !!f) ? fields : null;
        }
    }
    return null;
}

/**
 * The entity (and, when it can be told, the field) holding the foreign key that still references
 * the row. Among entities whose table matches, one with a field pointing at this entity wins.
 */
function findReferencingField(v: ConstraintViolation, context: WriteErrorContext): { Entity: EntityInfo; Field: EntityFieldInfo | null } | null {
    const candidates = entitiesForTable(v.ReferencingTable, context.Entities);
    const targetIDs = [context.EntityInfo.ID];
    const fieldsPointingAtTarget = (e: EntityInfo): EntityFieldInfo[] => FilterByUUIDs(e.Fields, targetIDs, (f) => f.RelatedEntityID);
    const holder = candidates.find((e) => fieldsPointingAtTarget(e).length > 0) ?? (candidates.length === 1 ? candidates[0] : null);
    if (!holder) {
        return null;
    }
    if (v.ReferencingColumn) {
        return { Entity: holder, Field: findField(holder, v.ReferencingColumn) };
    }
    const fkFields = fieldsPointingAtTarget(holder);
    return { Entity: holder, Field: fkFields.length === 1 ? fkFields[0] : null };
}

/**
 * The field of the entity being saved whose foreign key points at a missing row, found from the
 * referenced table the message names. Null unless exactly one field points at that table.
 */
function findForeignKeyField(v: ConstraintViolation, context: WriteErrorContext): { Entity: EntityInfo; Field: EntityFieldInfo } | null {
    const referencedByID = IndexByUUID(entitiesForTable(v.ReferencedTable, context.Entities));
    const matches: Array<{ Entity: EntityInfo; Field: EntityFieldInfo }> = [];
    for (const field of context.EntityInfo.Fields) {
        const target = field.RelatedEntityID ? referencedByID.Get(field.RelatedEntityID) : undefined;
        if (target) {
            matches.push({ Entity: target, Field: field });
        }
    }
    return matches.length === 1 ? matches[0] : null;
}

/** Entities whose base table is `table` (`schema.table` on SQL Server, a bare name on PostgreSQL). */
function entitiesForTable(table: string | null, entities: readonly EntityInfo[]): EntityInfo[] {
    if (!table) {
        return [];
    }
    return entities.filter((e) => tableIsEntity(table, e));
}

/** True when `table` (`schema.table` or a bare name) is the entity's base table. */
function tableIsEntity(table: string | null, entity: EntityInfo): boolean {
    if (!table) {
        return false;
    }
    const dot = table.indexOf('.');
    const schema = dot >= 0 ? table.slice(0, dot) : null;
    const baseTable = dot >= 0 ? table.slice(dot + 1) : table;
    return namesEqual(entity.BaseTable, baseTable) && (schema === null || namesEqual(entity.SchemaName, schema));
}

/**
 * True when field-level security hides any of these fields from the caller, in which case the
 * message names none of them. With no caller to check against, an entity under field-level
 * security hides them all.
 */
function fieldsHiddenFromCaller(fields: readonly EntityFieldInfo[], context: WriteErrorContext): boolean {
    const entity = context.EntityInfo;
    if (!entity.EffectiveReadFieldSecurityApplies) {
        return false;
    }
    if (!context.User) {
        return true;
    }
    const denied = entity.GetEffectiveDeniedReadFields(context.User);
    return fields.some((f) => denied.has(f.Name.trim().toLowerCase()));
}

function findField(entity: EntityInfo, name: string): EntityFieldInfo | null {
    return entity.Fields.find((f) => namesEqual(f.Name, name)) ?? null;
}

function fieldError(field: EntityFieldInfo, message: string): ValidationErrorInfo {
    return new ValidationErrorInfo(field.Name, message, null, ValidationErrorType.Failure);
}

/** "Email", "Action and Name", "Code, Region and Year". */
function joinFieldLabels(fields: readonly EntityFieldInfo[]): string {
    const labels = fields.map((f) => f.DisplayNameOrName);
    if (labels.length <= 1) {
        return labels.join('');
    }
    return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

/**
 * "An" before a noun starting with a, e, i or o, otherwise "A". A leading "u" takes "A" because
 * entity nouns starting with it ("User", "Unit") are mostly pronounced "you".
 */
function indefiniteArticle(noun: string): string {
    return 'aeioAEIO'.includes(noun.charAt(0)) ? 'An' : 'A';
}

function namesEqual(a: string | null | undefined, b: string | null | undefined): boolean {
    return !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
}
