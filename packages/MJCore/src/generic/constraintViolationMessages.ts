import { FilterByUUIDs, GeneratePluralName, IndexByUUID, ValidationErrorInfo, ValidationErrorType } from '@memberjunction/global';
import { EntityFieldInfo, EntityInfo } from './entityInfo';
import { UserInfo } from './securityInfo';
import { SaveErrorMessageForUser } from './constraintErrorRedaction';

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
    /** The table holding the foreign key, schema-qualified on SQL Server, bare on PostgreSQL. */
    ReferencingTable: string | null;
    /** The foreign-key column in {@link ReferencingTable}, when the message names it (SQL Server). */
    ReferencingColumn: string | null;
    /** The table the foreign key points at, when the message names it. */
    ReferencedTable: string | null;
}

/** A failure message a caller may see, plus the fields it concerns (for a form to highlight). */
export interface CallerSafeWriteError {
    Message: string;
    /** One entry per field the failure concerns; empty when it concerns no particular field. */
    Errors: ValidationErrorInfo[];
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
}

/** The caller message for a unique violation that matches no key set the metadata knows. */
export const GENERIC_UNIQUE_VIOLATION_MESSAGE = 'A record with these values already exists.';
/** The caller message for a foreign key pointing at a row that does not exist. */
export const GENERIC_MISSING_REFERENCE_MESSAGE = 'One of the values refers to a record that does not exist.';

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
    const violation = ParseConstraintViolation(message);
    if (violation) {
        return DescribeConstraintViolation(violation, context);
    }
    return { Message: SaveErrorMessageForUser(message, context.EntityInfo, context.User), Errors: [] };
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
            return { Message: GENERIC_UNIQUE_VIOLATION_MESSAGE, Errors: [] };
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
        ReferencingTable: null,
        ReferencingColumn: null,
        ReferencedTable: null,
        ...parts,
    };
}

/** SQL Server 2627 (unique / primary key constraint) and 2601 (unique index). */
function parseSQLServerUnique(message: string): ConstraintViolation | null {
    const uniqueKey = quotedAfter(message, 'Violation of UNIQUE KEY constraint ');
    if (uniqueKey !== null) {
        return violation('unique', uniqueKey);
    }
    const primaryKey = quotedAfter(message, 'Violation of PRIMARY KEY constraint ');
    if (primaryKey !== null) {
        return violation('unique', primaryKey, { IsPrimaryKey: true });
    }
    if (message.includes('Cannot insert duplicate key row in object ')) {
        return violation('unique', quotedAfter(message, ' with unique index '));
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
        return { Message: GENERIC_UNIQUE_VIOLATION_MESSAGE, Errors: [] };
    }
    const label = joinFieldLabels(fields);
    const noun = SingularEntityDisplayName(entity);
    const message = noun
        ? `${indefiniteArticle(noun)} ${noun} with this ${label} already exists.`
        : `A record with this ${label} already exists in ${entity.DisplayNameOrName}.`;
    return { Message: message, Errors: fields.map((f) => fieldError(f, message)) };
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
    return { Message: `This ${noun} ${action} because other records still reference it${where}.`, Errors: [] };
}

function describeMissingReference(v: ConstraintViolation, context: WriteErrorContext): CallerSafeWriteError {
    const target = findForeignKeyField(v, context);
    if (!target || fieldsHiddenFromCaller([target.Field], context)) {
        return { Message: GENERIC_MISSING_REFERENCE_MESSAGE, Errors: [] };
    }
    const message = `${target.Field.DisplayNameOrName} refers to a record that does not exist in ${target.Entity.DisplayNameOrName}.`;
    return { Message: message, Errors: [fieldError(target.Field, message)] };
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
    const dot = table.indexOf('.');
    const schema = dot >= 0 ? table.slice(0, dot) : null;
    const baseTable = dot >= 0 ? table.slice(dot + 1) : table;
    return entities.filter((e) => namesEqual(e.BaseTable, baseTable) && (schema === null || namesEqual(e.SchemaName, schema)));
}

/**
 * True when field-level security hides any of these fields from the caller, in which case the
 * message names none of them. With no caller to check against, an entity under field-level
 * security hides them all.
 */
function fieldsHiddenFromCaller(fields: readonly EntityFieldInfo[], context: WriteErrorContext): boolean {
    const entity = context.EntityInfo;
    if (!entity.FieldLevelSecurityApplies) {
        return false;
    }
    if (!context.User) {
        return true;
    }
    const denied = entity.GetDeniedReadFields(context.User);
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
