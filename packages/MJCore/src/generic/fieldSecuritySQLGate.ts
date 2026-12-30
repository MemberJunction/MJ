import { NormalizeUUID, ScanSQLForScreening, SQLScreeningDialect, SQLScreeningToken } from '@memberjunction/global';
import { AutoQuoteLeavesWordBare, GetDialect, IdentifierMatches } from '@memberjunction/sql-dialect';
import { CurrentFieldSecurityGeneration, EntityInfo, FieldSecurityError, FieldSecurityUserRolesKey } from './entityInfo';
import { ImpersonationEntityPolicy } from './impersonationEntityPolicy';
import { UserInfo } from './securityInfo';
import { DeclaredQueryRelation, GetDeclaredQueryRelation, GetDeniedServerOnlyFields, HasAnyRegisteredServerOnlyFields } from './dataHooks';

/** Options for {@link FieldSecuritySQLGate.RelationEntities}. */
export interface RelationEntitiesOptions {
    /**
     * Also count the entities read by each schema-qualified view or table function the statement
     * reads that is declared with `RegisterDeclaredQueryRelation`. For a saved query's SQL only.
     */
    IncludeDeclaredRelations?: boolean;
}

/** Why {@link FieldSecuritySQLGate} refuses a piece of SQL. */
export type FieldSecurityViolationKind = 'DeniedField' | 'WholeRow' | 'Unresolvable' | 'UnknownRelation';

/** One reason {@link FieldSecuritySQLGate.FindViolation} refuses a piece of SQL. */
export interface FieldSecurityViolation {
    Kind: FieldSecurityViolationKind;
    /**
     * `DeniedField`: the reference as the database reads it (a quoted identifier's bare name; on
     * PostgreSQL an unquoted name in lower case). `WholeRow`: the construct, such as `FOR JSON`.
     * `Unresolvable`: why the text could not be read. `UnknownRelation`: the relation the catalog
     * does not know.
     */
    Reference: string;
    /** The entity whose denial the reference reaches; null when the text could not be read. */
    Entity: EntityInfo | null;
}

/** What {@link FieldSecuritySQLGate} needs to judge one piece of SQL for one user. */
export interface FieldSecuritySQLContext {
    /** The acting user. */
    User: UserInfo;
    /** The dialect whose lexical rules the database applies to the text. */
    Dialect: SQLScreeningDialect;
    /** Every entity the provider knows, so base views and tables named in the text are recognized. */
    Catalog: readonly EntityInfo[];
    /**
     * For a filter, sort or aggregate fragment: the entity whose view the fragment runs against.
     * Its columns can be named without a qualifier, so its denied fields are always checked.
     */
    TargetEntity?: EntityInfo | null;
    /** Entities the SQL is known to read beyond those its text names, such as a query's declared entities. */
    ReadEntities?: readonly EntityInfo[];
    /**
     * For a whole statement, such as a saved query's SQL: refuse, for a user carrying any field
     * denial, a relation that is not a CTE and not the base view or base table of a catalog entity
     * (a custom view, synonym, table-valued function, temp table, or a name in another schema or
     * database), and `EXEC`/`CALL`. What such a relation reads cannot be checked.
     */
    RefuseUnknownRelations?: boolean;
    /**
     * With {@link RefuseUnknownRelations}, for a saved query's SQL: a schema-qualified view or table
     * function declared with `RegisterDeclaredQueryRelation` is not unknown, when the user is denied
     * no field on any entity it reads. When the user is, it is refused all the same: the object can
     * return a denied column under another name, so its output cannot be checked by name (#7624).
     */
    AllowDeclaredRelations?: boolean;
    /**
     * For a saved query's rendered SQL: the character offsets of `*` tokens that a structural
     * reading of the whole statement has shown reach the caller only as output columns (a plain
     * `*` or `alias.*` select item of a block whose rows become the result unchanged in shape).
     * Such a star is not refused as a whole-row read; the caller must instead drop the denied
     * columns it brings from the result. Every other star is judged as usual.
     */
    ProjectionStarOffsets?: ReadonlySet<number>;
    /**
     * For a parameterized `ExtraFilter`: the normalized (leading-`@`-stripped) parameter names
     * supplied in `RunViewParams.Parameters`. On PostgreSQL, `@` is the unary absolute-value
     * operator (`@salary` evaluates `abs(salary)`), so an `@`-prefixed word is treated as a
     * bound parameter placeholder only when its name is in this set.
     */
    ParameterNames?: ReadonlySet<string>;
}

/** A catalog name, folded, mapped to the entities whose base view or base table carries it. */
type RelationIndex = Map<string, EntityInfo[]>;

/** One denied field of one entity in the restricted set. */
interface DeniedName {
    Name: string;
    Entity: EntityInfo;
}

/** The per-call state of one analysis. */
interface SQLReadAnalysis {
    /** The text the tokens were read from. */
    SQL: string;
    Tokens: SQLScreeningToken[];
    Context: FieldSecuritySQLContext;
    /** Folded qualifier (relation name or alias) → the entities it may stand for. */
    Bindings: Map<string, Set<EntityInfo>>;
    /** Token indexes that declare a relation (`FROM x`). */
    RelationDeclarations: Set<number>;
    /** Token indexes that declare a relation's alias (`FROM x a`). */
    AliasDeclarations: Set<number>;
    /** Folded names (relation names and aliases) that stand for an entity the user is denied fields on. */
    RestrictedQualifiers: Set<string>;
    /** Entities the user is denied at least one field on, among those the SQL reads. */
    Restricted: Set<EntityInfo>;
    Denied: DeniedName[];
}

/** Functions whose `*` argument counts rows and reads no column. */
const ROW_COUNT_FUNCTIONS = new Set(['count', 'count_big']);

/** Words after which a relation name declares a relation (`FROM x`, `JOIN x`, `APPLY x`). */
const RELATION_KEYWORDS = new Set(['from', 'join', 'apply']);

/** Words that may stand between a relation keyword and the relation (`FROM ONLY x`, `JOIN LATERAL f(…)`). */
const RELATION_MODIFIERS = new Set(['only', 'lateral']);

/** Words in a relation position that are not a relation's name (`FROM (SELECT …)`, `FROM (VALUES …)`). */
const NOT_RELATION_NAMES = new Set(['select', 'values', 'with', 'table', 'only', 'lateral']);

/** Words that run a stored procedure, whose reads cannot be checked. */
const PROCEDURE_CALL_WORDS = new Set(['exec', 'execute', 'call']);

/**
 * Words directly inside `EXISTS (…)` that make its `SELECT *` read column values: a set operation
 * compares whole rows, and an ordinal ORDER BY with OFFSET/FETCH/LIMIT picks rows by a column.
 */
const EXISTS_ROW_READING_WORDS = new Set(['union', 'intersect', 'except', 'order', 'offset', 'fetch', 'limit']);

/** Control, format and default-ignorable characters, which a database collation may give no weight to. */
const INVISIBLE_CHARACTER = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

/** Words that start a clause, so they never follow `*` as a multiplication operand. */
const CLAUSE_WORDS = new Set([
    'from', 'where', 'group', 'order', 'having', 'union', 'except', 'intersect', 'into', 'for', 'window',
    'limit', 'offset', 'fetch', 'as', 'option', 'returning', 'qualify',
]);

/** Words that end in a position where `*` is a select list, not a multiplication. */
const SELECT_LIST_WORDS = new Set(['select', 'distinct', 'all', 'top', 'percent', 'ties', 'returning', 'by', 'as']);

/** Words that cannot be a relation alias, because the grammar reads them as the next clause. */
const ALIAS_STOP_WORDS = new Set([
    'where', 'join', 'inner', 'left', 'right', 'full', 'cross', 'outer', 'on', 'group', 'order', 'having', 'union',
    'except', 'intersect', 'limit', 'offset', 'fetch', 'for', 'window', 'apply', 'pivot', 'unpivot', 'tablesample',
    'natural', 'lateral', 'with', 'using', 'select', 'returning', 'into', 'values', 'set', 'option', 'as', 'and', 'or',
]);

/**
 * A user's field denials across a whole catalog: whether there are any, and (built on first
 * request) the profile key naming them. Valid while the catalog's length, the field-security
 * generation and the user's roles are what they were when it was filled.
 */
interface CatalogDenialSummary {
    Length: number;
    Generation: number;
    RolesKey: string;
    APIKeyRowFilters: UserInfo['APIKeyRowFilters'];
    Impersonated: boolean;
    HasAnyDenial: boolean;
    ProfileKey?: string;
}

/** Per-catalog, per-user denial summaries (see {@link FieldSecuritySQLGate.CatalogHasDenialsForUser}). */
const catalogDenialCache = new WeakMap<readonly EntityInfo[], WeakMap<UserInfo, CatalogDenialSummary>>();

/** Per-catalog relation index, rebuilt when the catalog array changes length. */
const relationIndexCache = new WeakMap<readonly EntityInfo[], { Length: number; Index: RelationIndex }>();

/**
 * SECURITY — the field-level security gate for SQL text a caller authors: RunView filters, sorts and
 * aggregate expressions, a saved view's stored clauses, dataset item filters, and the rendered SQL
 * of a saved query.
 *
 * Output projection alone is not enough. A user denied `Salary` who can write
 * `ExtraFilter: "Salary > 200000"`, sort by it, or aggregate `MIN(Salary)` reconstructs its values
 * from which rows come back. This gate refuses such text before it reaches the cache or the
 * database, for every caller: client requests, agents and actions alike.
 *
 * ## How it reads the text
 *
 * The text is split into tokens with the database's own lexical rules
 * (`ScanSQLForScreening`), so a name inside a string literal or a comment is not a reference, and a
 * `[bracketed]` or `"quoted"` name is read as the bare name it is. Every unquoted word and quoted
 * identifier is then compared with every denied field of every entity the SQL reads:
 * - the entity the fragment filters (its columns can be named unqualified);
 * - the entities whose base view or base table the text names, such as a subquery's FROM;
 * - any entities the caller says the SQL reads.
 *
 * A name matches a denied field by the rule `IdentifierMatches` states, or when the two are equal
 * after Unicode compatibility folding, accent stripping and case folding, the comparisons a
 * database collation can make. So a look-alike spelling that the database would still resolve to
 * the denied column is refused too. Each name is compared on its own, so one denied name inside
 * another can never hide it.
 *
 * A reference qualified by an alias or view name that binds only to entities whose denied set
 * does not hold that name is not a reference to a denied field. An unknown qualifier is checked
 * against every restricted entity.
 *
 * ## Whole-row constructs
 *
 * For a user denied something on an entity the SQL reads, constructs that read a whole row without
 * naming its columns are refused: `SELECT *` and `alias.*` (except directly inside `EXISTS (…)`
 * whose body has no set operation or row-picking ORDER BY), `FOR JSON`, `FOR XML`, any function of
 * `*` other than `COUNT(*)`/`COUNT_BIG(*)` (for example `CHECKSUM(*)`), `NATURAL JOIN`, a column
 * alias list on such a relation, and a relation or its alias used as a value (PostgreSQL's
 * whole-row reference, as in `row_to_json(e)` or `TABLE vw`). A user with no denials on the
 * entities read is not affected; ordinary subqueries keep working.
 *
 * ## Failing closed
 *
 * Text the scanner cannot read the way the database does is refused for any user who carries a
 * denial on an entity the SQL could read. So is a name holding a control, format or
 * default-ignorable character (a zero-width joiner, a direction mark), which a collation may give
 * no weight to.
 *
 * ## Unknown columns
 *
 * A reference to a column that does not exist reaches the database, which rejects it. For a user
 * carrying denials, {@link FieldSecuritySQLGate.ErrorForInvalidColumn} turns that rejection into the
 * same {@link FieldSecurityError} a denied column gets, so the two cannot be told apart.
 */
export class FieldSecuritySQLGate {
    /**
     * The first reason `sql` must be refused for `context.User`, or null when it may run.
     *
     * @param sql A filter, sort or aggregate fragment, or a whole statement
     * @param context The user, dialect, catalog and the entities the SQL is known to read
     */
    public static FindViolation(sql: string | null | undefined, context: FieldSecuritySQLContext): FieldSecurityViolation | null {
        if (typeof sql !== 'string' || sql.trim().length === 0 || !context?.User) {
            return null;
        }
        if (!FieldSecuritySQLGate.mayReadRestrictedEntity(context)) {
            return FieldSecuritySQLGate.FindServerOnlyFieldViolation(sql, context);
        }
        const scan = ScanSQLForScreening(sql, context.Dialect);
        if (!scan.Classified) {
            return { Kind: 'Unresolvable', Reference: scan.Error ?? 'the text could not be read', Entity: null };
        }
        const dynamicSQL = FieldSecuritySQLGate.findDynamicSQLCall(scan.Tokens, context.Dialect);
        if (dynamicSQL) {
            return { Kind: 'Unresolvable', Reference: `${dynamicSQL}()`, Entity: null };
        }
        if (scan.Tokens.some((t) => t.Kind !== 'string' && INVISIBLE_CHARACTER.test(t.Text))) {
            return { Kind: 'Unresolvable', Reference: 'a name contains an invisible character', Entity: null };
        }
        const unknownRelation = context.RefuseUnknownRelations ? FieldSecuritySQLGate.findUnknownRelation(scan.Tokens, context) : null;
        if (unknownRelation) {
            return { Kind: 'UnknownRelation', Reference: unknownRelation, Entity: null };
        }
        const analysis = FieldSecuritySQLGate.analyze(sql, scan.Tokens, context);
        if (analysis.Restricted.size > 0) {
            const flsViolation = FieldSecuritySQLGate.findDeniedReference(analysis) ?? FieldSecuritySQLGate.findWholeRowConstruct(analysis);
            if (flsViolation) {
                return flsViolation;
            }
        }
        return FieldSecuritySQLGate.FindServerOnlyFieldViolation(sql, context);
    }

    /**
     * Enforces registered server-only entity fields (e.g., `MJ: Pages.PasswordHash`) WITHOUT
     * marking unrelated users or unrelated SQL as field-restricted (`CatalogHasDenialsForUser` and
     * `RefuseUnknownRelations` remain strictly driven by declarative FLS).
     *
     * Refuses any SQL that reads an entity with active server-only denials AND references one of
     * those server-only columns or uses a whole-row construct (`SELECT *`, `FOR JSON`, `row_to_json`)
     * against that entity. Unrelated SQL (such as `jsonb_array_elements`, `pg_attribute`, or
     * alternate base views on other entities) is completely untouched.
     */
    public static FindServerOnlyFieldViolation(
        sql: string | null | undefined,
        context: FieldSecuritySQLContext,
    ): FieldSecurityViolation | null {
        if (typeof sql !== 'string' || sql.trim().length === 0 || !HasAnyRegisteredServerOnlyFields()) {
            return null;
        }
        const targetHasServerOnly = Boolean(context.TargetEntity && GetDeniedServerOnlyFields(context.TargetEntity.Name).size > 0);
        const readHasServerOnly = Boolean(context.ReadEntities?.some((e) => e && GetDeniedServerOnlyFields(e.Name).size > 0));
        const catalogHasServerOnly = Boolean(context.Catalog?.some((e) => e && GetDeniedServerOnlyFields(e.Name).size > 0));
        if (!targetHasServerOnly && !readHasServerOnly && !catalogHasServerOnly) {
            return null;
        }
        const scan = ScanSQLForScreening(sql, context.Dialect);
        if (!scan.Classified) {
            return { Kind: 'Unresolvable', Reference: scan.Error ?? 'the text could not be read', Entity: null };
        }
        const analysis = FieldSecuritySQLGate.analyzeServerOnly(sql, scan.Tokens, context);
        if (analysis.Restricted.size === 0) {
            return null;
        }
        const dynamicSQL = FieldSecuritySQLGate.findDynamicSQLCall(scan.Tokens, context.Dialect);
        if (dynamicSQL) {
            return { Kind: 'Unresolvable', Reference: `${dynamicSQL}()`, Entity: null };
        }
        if (scan.Tokens.some((t) => t.Kind !== 'string' && INVISIBLE_CHARACTER.test(t.Text))) {
            return { Kind: 'Unresolvable', Reference: 'a name contains an invisible character', Entity: null };
        }
        return FieldSecuritySQLGate.findDeniedReference(analysis) ?? FieldSecuritySQLGate.findWholeRowConstruct(analysis);
    }

    /**
     * The first reason the sort fragment `orderBy` must be refused for `context.User`, or null.
     * Everything {@link FindViolation} refuses, and, for a user denied a field on
     * `context.TargetEntity`, a sort item that is a column position (`3 DESC`). A position names a
     * column of the select list without spelling it, and an entity-object read selects every
     * column, so `ORDER BY 3` can sort by a denied field. It is refused as a whole-row construct.
     */
    public static FindSortViolation(orderBy: string | null | undefined, context: FieldSecuritySQLContext): FieldSecurityViolation | null {
        return (
            FieldSecuritySQLGate.FindViolation(orderBy, context) ??
            FieldSecuritySQLGate.findSortByPosition(orderBy, context) ??
            FieldSecuritySQLGate.findServerOnlySortByPosition(orderBy, context)
        );
    }

    /**
     * Throws a {@link FieldSecurityError} when {@link FindViolation} refuses `sql`. The error names
     * `entityName`, the entity the caller is reading, never the entity a subquery reaches, so a
     * refusal says nothing a "no such column" error would not.
     */
    public static AssertAllowed(sql: string | null | undefined, context: FieldSecuritySQLContext, entityName: string): void {
        const violation = FieldSecuritySQLGate.FindViolation(sql, context);
        if (violation) {
            throw FieldSecuritySQLGate.ErrorForViolation(violation, entityName);
        }
    }

    /**
     * Checks a whole statement, such as a saved query's rendered SQL, against the denied fields of
     * every entity it reads. The entities come from the base views and tables the text names, plus
     * `readEntities`. References are checked wherever they appear: the select list, WHERE, JOIN,
     * GROUP BY, ORDER BY and HAVING. For a user carrying any field denial, a relation the catalog
     * does not know is refused too ({@link FieldSecuritySQLContext.RefuseUnknownRelations}).
     * Throws a {@link FieldSecurityError} on the first violation, naming the entity whose denial
     * it reached (or `fallbackEntityName` when none).
     */
    public static AssertStatementAllowed(
        sql: string,
        user: UserInfo,
        catalog: readonly EntityInfo[],
        dialect: SQLScreeningDialect,
        readEntities?: readonly EntityInfo[],
        fallbackEntityName = 'query',
    ): void {
        const violation = FieldSecuritySQLGate.FindViolation(sql, {
            User: user, Dialect: dialect, Catalog: catalog, ReadEntities: readEntities, RefuseUnknownRelations: true,
        });
        if (violation) {
            throw FieldSecuritySQLGate.ErrorForViolation(violation, violation.Entity?.Name ?? fallbackEntityName);
        }
    }

    /** The error a violation raises, naming `entityName`. */
    public static ErrorForViolation(violation: FieldSecurityViolation, entityName: string): FieldSecurityError {
        if (violation.Kind === 'DeniedField') {
            return new FieldSecurityError(violation.Reference, entityName);
        }
        if (violation.Kind === 'WholeRow') {
            return new FieldSecurityError('*', entityName, FieldSecurityWholeRowMessage(violation.Reference, entityName));
        }
        // Unresolvable and UnknownRelation share one message, which says nothing about what the text names.
        return new FieldSecurityError('', entityName, FieldSecurityUnresolvableSQLMessage(entityName));
    }

    /**
     * For a user carrying field denials on `entity`, the {@link FieldSecurityError} a database's
     * "no such column" rejection becomes, so a column that does not exist and a column that is
     * denied produce the same error. Null when the user carries no denials there, or the error is
     * not a "no such column" rejection.
     *
     * Reads SQL Server's `Invalid column name 'x'` and `The multi-part identifier "a.x" could not be
     * bound`, and PostgreSQL's `column "x" does not exist` and `column a.x does not exist`.
     */
    public static ErrorForInvalidColumn(error: unknown, entity: EntityInfo | null | undefined, user: UserInfo | null | undefined): FieldSecurityError | null {
        if (!entity || !user || !FieldSecuritySQLGate.UserCarriesDenials([entity], user)) {
            return null;
        }
        const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
        const column = FieldSecuritySQLGate.invalidColumnName(message);
        return column === null ? null : new FieldSecurityError(column, entity.Name);
    }

    /**
     * The entities whose base view or base table `sql` reads as a relation: a name after FROM, JOIN
     * or APPLY, or in a FROM list, wherever it appears (subqueries and CTE bodies included), with
     * schema qualifiers skipped. A name in a literal or a comment is not a relation. A bare name
     * shared by entities in several schemas yields each of them, so the set never misses a read.
     * A relation inside a parenthesized join and PostgreSQL's `FROM ONLY x` count too. Null when
     * the text cannot be read the way the database reads it.
     *
     * With `options.IncludeDeclaredRelations`, the entities each declared view or table function in
     * the text reads count too; null when a declaration names an entity the catalog does not hold.
     */
    public static RelationEntities(
        sql: string | null | undefined,
        catalog: readonly EntityInfo[],
        dialect: SQLScreeningDialect,
        options?: RelationEntitiesOptions,
    ): EntityInfo[] | null {
        if (typeof sql !== 'string' || sql.trim().length === 0) {
            return [];
        }
        const scan = ScanSQLForScreening(sql, dialect);
        if (!scan.Classified) {
            return null;
        }
        const index = FieldSecuritySQLGate.relationIndex(catalog);
        const found = new Set<EntityInfo>();
        scan.Tokens.forEach((token, i) => {
            if (!FieldSecuritySQLGate.isName(token) || !FieldSecuritySQLGate.isRelationDeclaration(scan.Tokens, i)) return;
            index.get(FoldIdentifier(token.Text))?.forEach((entity) => found.add(entity));
        });
        if (options?.IncludeDeclaredRelations) {
            for (let i = 0; i < scan.Tokens.length; i++) {
                const declared = FieldSecuritySQLGate.declaredRelationAt(scan.Tokens, i);
                if (!declared) continue;
                const entities = FieldSecuritySQLGate.declaredRelationEntities(declared, catalog);
                if (!entities) return null;
                entities.forEach((entity) => found.add(entity));
            }
        }
        return [...found];
    }

    /**
     * The declared views and table functions (`RegisterDeclaredQueryRelation`) `sql` reads, each
     * once: a schema-qualified name in a relation position, declared under that schema. Null when
     * the text cannot be read the way the database reads it. A caller that masks denied columns by
     * name needs this, because such an object can return a column under another name.
     */
    public static DeclaredRelationsRead(sql: string | null | undefined, dialect: SQLScreeningDialect): DeclaredQueryRelation[] | null {
        if (typeof sql !== 'string' || sql.trim().length === 0) {
            return [];
        }
        const scan = ScanSQLForScreening(sql, dialect);
        if (!scan.Classified) {
            return null;
        }
        const found = new Set<DeclaredQueryRelation>();
        for (let i = 0; i < scan.Tokens.length; i++) {
            const declared = FieldSecuritySQLGate.declaredRelationAt(scan.Tokens, i);
            if (declared) found.add(declared);
        }
        return [...found];
    }

    /**
     * True when `user` is denied at least one field on at least one of `entities` via declarative FLS,
     * counting a declared column hidden from them ({@link EntityInfo.GetEffectiveDeniedReadFields}).
     */
    public static UserCarriesDenials(entities: Iterable<EntityInfo | null | undefined>, user: UserInfo): boolean {
        for (const entity of entities) {
            if (entity?.EffectiveReadFieldSecurityApplies && entity.GetEffectiveDeniedReadFields(user).size > 0) {
                return true;
            }
        }
        return false;
    }

    /**
     * True when `user` is denied at least one field on any entity of `catalog`.
     *
     * Memoized per (catalog, user): after the first call it costs a few comparisons. The memo is
     * discarded when the catalog array changes length, when the field-security generation moves
     * (an entity rebuilt, a flag assigned, a cache invalidated; see
     * `CurrentFieldSecurityGeneration`) or when the user's roles, API-key row filters or impersonation
     * change, which are everything the answer depends on. A catalog swapped for a new array starts a new memo.
     */
    public static CatalogHasDenialsForUser(catalog: readonly EntityInfo[] | null | undefined, user: UserInfo): boolean {
        return FieldSecuritySQLGate.catalogDenialSummary(catalog, user).HasAnyDenial;
    }

    /**
     * Every field `user` may not read across `catalog`: one `entityID:field,field` entry per
     * entity on which the user is denied something, sorted. '' for a user denied nothing.
     * Memoized exactly as {@link CatalogHasDenialsForUser}.
     */
    public static CatalogDenialProfileKey(catalog: readonly EntityInfo[] | null | undefined, user: UserInfo): string {
        const summary = FieldSecuritySQLGate.catalogDenialSummary(catalog, user);
        if (!summary.HasAnyDenial) {
            return '';
        }
        summary.ProfileKey ??= FieldSecuritySQLGate.buildDenialProfileKey(catalog ?? [], user);
        return summary.ProfileKey;
    }

    /** The current summary for (`catalog`, `user`), rebuilt when any part of its key moved. */
    private static catalogDenialSummary(catalog: readonly EntityInfo[] | null | undefined, user: UserInfo): CatalogDenialSummary {
        const entities = catalog ?? [];
        const generation = CurrentFieldSecurityGeneration();
        const rolesKey = FieldSecurityUserRolesKey(user);
        const impersonated = ImpersonationEntityPolicy.Instance.IsImpersonated(user);
        let byUser = catalogDenialCache.get(entities);
        const existing = byUser?.get(user);
        if (existing && existing.Length === entities.length && existing.Generation === generation && existing.RolesKey === rolesKey
            && existing.APIKeyRowFilters === user.APIKeyRowFilters && existing.Impersonated === impersonated) {
            return existing;
        }
        const summary: CatalogDenialSummary = {
            Length: entities.length,
            Generation: generation,
            RolesKey: rolesKey,
            APIKeyRowFilters: user.APIKeyRowFilters,
            Impersonated: impersonated,
            HasAnyDenial: FieldSecuritySQLGate.UserCarriesDenials(entities, user),
        };
        if (!byUser) {
            byUser = new WeakMap();
            catalogDenialCache.set(entities, byUser);
        }
        byUser.set(user, summary);
        return summary;
    }

    /** The uncached walk behind {@link CatalogDenialProfileKey}. */
    private static buildDenialProfileKey(catalog: readonly EntityInfo[], user: UserInfo): string {
        const entries: string[] = [];
        for (const entity of catalog) {
            if (!entity?.EffectiveReadFieldSecurityApplies) continue;
            const denied = entity.GetEffectiveDeniedReadFields(user);
            if (denied.size > 0) {
                entries.push(`${NormalizeUUID(entity.ID)}:${[...denied].sort().join(',')}`);
            }
        }
        return entries.sort().join(';');
    }

    /**
     * The column a database "no such column" message names, or null. A qualified name gives its
     * last part, which is what the gate reports for the same reference.
     */
    private static invalidColumnName(message: string): string | null {
        // Database messages are short; bounding the input keeps every scan below cheap even if an
        // error echoes a long caller-supplied string.
        const text = message.length > FieldSecuritySQLGate.maxErrorMessageScanLength
            ? message.slice(0, FieldSecuritySQLGate.maxErrorMessageScanLength)
            : message;
        const patterns = [
            /Invalid column name '((?:[^']|'')+)'/i,
            /multi-part identifier "((?:[^"]|"")+)" could not be bound/i,
            /column "((?:[^"]|"")+)" does not exist/i,
        ];
        for (const pattern of patterns) {
            const match = pattern.exec(text);
            if (match) {
                return FieldSecuritySQLGate.lastIdentifierPart(match[1]);
            }
        }
        const path = FieldSecuritySQLGate.postgresColumnPath(text);
        return path === null ? null : FieldSecuritySQLGate.lastIdentifierPart(path);
    }

    /** Longest prefix of a database error message scanned for a column name. */
    private static readonly maxErrorMessageScanLength = 2000;

    /** The last dot-separated part of an identifier path, unquoted and unescaped. */
    private static lastIdentifierPart(path: string): string {
        const parts = path.split('.');
        return parts[parts.length - 1].replace(/^"|"$/g, '').replace(/''/g, "'").replace(/""/g, '"');
    }

    /**
     * The identifier path in a PostgreSQL `column <path> does not exist` message (for example
     * `e.salry` or `"E"."Salry"`), or null. Scanned by hand rather than with a regular expression:
     * the path's parts may themselves contain dots, and a pattern that allows that backtracks
     * exponentially on crafted input.
     */
    private static postgresColumnPath(message: string): string | null {
        const lower = message.toLowerCase();
        const prefix = 'column ';
        const suffix = ' does not exist';
        let from = 0;
        for (let at = lower.indexOf(prefix, from); at !== -1; at = lower.indexOf(prefix, from)) {
            const start = at + prefix.length;
            const end = FieldSecuritySQLGate.identifierPathEnd(message, start);
            if (end > start && lower.startsWith(suffix, end)) {
                return message.slice(start, end);
            }
            from = at + 1;
        }
        return null;
    }

    /**
     * Index just past an identifier path starting at `start`: a run of non-space characters in
     * which double-quoted segments (with `""` escapes) may contain spaces. Returns `start` when no
     * path starts there, and -1 for an unterminated quote.
     */
    private static identifierPathEnd(message: string, start: number): number {
        let i = start;
        while (i < message.length && !/\s/.test(message[i])) {
            if (message[i] !== '"') {
                i++;
                continue;
            }
            i++; // opening quote
            while (i < message.length && !(message[i] === '"' && message[i + 1] !== '"')) {
                i += message[i] === '"' ? 2 : 1; // an escaped "" counts as one character
            }
            if (i >= message.length) return -1;
            i++; // closing quote
        }
        return i;
    }

    /**
     * The first call of a function the dialect forbids in caller SQL (one that runs SQL given as a
     * string, reads files or other databases), or null. What such a call reads cannot be checked.
     */
    private static findDynamicSQLCall(tokens: SQLScreeningToken[], dialect: SQLScreeningDialect): string | null {
        const forbidden = GetDialect(dialect).CallerSQLForbiddenFunctions;
        for (let i = 0; i < tokens.length - 1; i++) {
            const token = tokens[i];
            if (!FieldSecuritySQLGate.isName(token) || !FieldSecuritySQLGate.isSymbol(tokens[i + 1], '(')) continue;
            const name = token.Text.toLowerCase();
            if (forbidden.some((p) => (p.endsWith('*') ? name.startsWith(p.slice(0, -1)) : name === p))) return token.Text;
        }
        return null;
    }

    /**
     * True when the user carries a denial on any entity the SQL could read: the target, the
     * declared read entities (checked directly, as they need not be catalog members), or any
     * catalog entity, since the text can name any of them. The catalog answer is memoized
     * ({@link CatalogHasDenialsForUser}).
     *
     * Deliberately catalog-wide rather than "the target and read entities only". Which other
     * entities a fragment reads is only known once its text has been read the way the database
     * reads it: a subquery, a parenthesized join, a schema-qualified or bracketed name, or a name
     * spelled with look-alike characters all reach another entity's view. And text that cannot be
     * read at all, a dynamic-SQL call or an invisible character must be refused for such a user
     * whatever it appears to name. Every one of those checks needs the tokens, so a user with a
     * denial anywhere has every fragment tokenized; {@link analyze} then derives the read set, and
     * a fragment whose read set carries none of the user's denials passes without the
     * denied-name and whole-row checks.
     */
    private static mayReadRestrictedEntity(context: FieldSecuritySQLContext): boolean {
        const user = context.User;
        if (context.TargetEntity && FieldSecuritySQLGate.UserCarriesDenials([context.TargetEntity], user)) {
            return true;
        }
        if (context.ReadEntities && FieldSecuritySQLGate.UserCarriesDenials(context.ReadEntities, user)) {
            return true;
        }
        return FieldSecuritySQLGate.CatalogHasDenialsForUser(context.Catalog, user);
    }

    /** Builds the relation bindings, the restricted set and its denied names. */
    private static analyze(sql: string, tokens: SQLScreeningToken[], context: FieldSecuritySQLContext): SQLReadAnalysis {
        const analysis: SQLReadAnalysis = {
            SQL: sql,
            Tokens: tokens,
            Context: context,
            Bindings: new Map(),
            RelationDeclarations: new Set(),
            AliasDeclarations: new Set(),
            RestrictedQualifiers: new Set(),
            Restricted: new Set(),
            Denied: [],
        };
        for (const entity of context.ReadEntities ?? []) {
            FieldSecuritySQLGate.addIfRestricted(analysis, entity);
        }
        const target = context.TargetEntity;
        if (target && FieldSecuritySQLGate.addIfRestricted(analysis, target)) {
            // The fragment runs inside `SELECT … FROM <base view>` with no alias, so the view's name
            // is the outer row: a PostgreSQL whole-row reference unless it qualifies a column.
            for (const name of [target.BaseView, target.BaseTable]) {
                if (name) FieldSecuritySQLGate.bind(analysis, name, [target], true);
            }
        }
        FieldSecuritySQLGate.bindRelations(analysis, FieldSecuritySQLGate.relationIndex(context.Catalog));
        for (const entity of analysis.Restricted) {
            const denied = entity.GetEffectiveDeniedReadFields(context.User);
            for (const field of entity.Fields) {
                if (denied.has(field.Name.trim().toLowerCase())) analysis.Denied.push({ Name: field.Name, Entity: entity });
            }
        }
        return analysis;
    }

    /** Adds `entity` to the restricted set when the user is denied a field on it via declarative FLS. */
    private static addIfRestricted(analysis: SQLReadAnalysis, entity: EntityInfo): boolean {
        if (!entity.EffectiveReadFieldSecurityApplies || entity.GetEffectiveDeniedReadFields(analysis.Context.User).size === 0) {
            return false;
        }
        analysis.Restricted.add(entity);
        return true;
    }

    /** Builds relation bindings and denied names restricted strictly to active server-only entity fields. */
    private static analyzeServerOnly(sql: string, tokens: SQLScreeningToken[], context: FieldSecuritySQLContext): SQLReadAnalysis {
        const analysis: SQLReadAnalysis = {
            SQL: sql,
            Tokens: tokens,
            Context: context,
            Bindings: new Map(),
            RelationDeclarations: new Set(),
            AliasDeclarations: new Set(),
            RestrictedQualifiers: new Set(),
            Restricted: new Set(),
            Denied: [],
        };
        const addIfServerOnly = (entity: EntityInfo): boolean => {
            if (GetDeniedServerOnlyFields(entity.Name).size === 0) {
                return false;
            }
            analysis.Restricted.add(entity);
            return true;
        };
        for (const entity of context.ReadEntities ?? []) {
            addIfServerOnly(entity);
        }
        const target = context.TargetEntity;
        if (target && addIfServerOnly(target)) {
            for (const name of [target.BaseView, target.BaseTable]) {
                if (name) FieldSecuritySQLGate.bind(analysis, name, [target], true);
            }
        }
        const index = FieldSecuritySQLGate.relationIndex(context.Catalog);
        analysis.Tokens.forEach((token, i) => {
            if (!FieldSecuritySQLGate.isName(token) || FieldSecuritySQLGate.isSymbol(analysis.Tokens[i + 1], '.')) return;
            const entities = index.get(FoldIdentifier(token.Text));
            if (!entities) return;
            const isTarget = FieldSecuritySQLGate.isRelationTarget(analysis.Tokens, i);
            const hasQualifier = FieldSecuritySQLGate.qualifierStart(analysis.Tokens, i) < i;
            const qualifierToken = hasQualifier ? analysis.Tokens[i - 2] : undefined;
            const matchedEntities = isTarget
                ? entities
                : entities.filter((e) => {
                      const foldedToken = FoldIdentifier(token.Text);
                      const matchesView = Boolean(e.BaseView && FoldIdentifier(e.BaseView) === foldedToken);
                      const matchesOwnSchema = Boolean(
                          qualifierToken &&
                              e.SchemaName &&
                              FoldIdentifier(qualifierToken.Text) === FoldIdentifier(e.SchemaName),
                      );
                      const matchesQualifiedTable = Boolean(
                          matchesOwnSchema && e.BaseTable && FoldIdentifier(e.BaseTable) === foldedToken,
                      );
                      return matchesView || matchesQualifiedTable;
                  });
            if (matchedEntities.length === 0) return;
            const restricted = matchedEntities.filter((e) => addIfServerOnly(e)).length > 0;
            FieldSecuritySQLGate.bind(analysis, token.Text, matchedEntities, restricted);
            if (!FieldSecuritySQLGate.isRelationDeclaration(analysis.Tokens, i)) return;
            analysis.RelationDeclarations.add(i);
            const aliasIndex = FieldSecuritySQLGate.aliasIndexAfter(analysis.Tokens, i);
            if (aliasIndex !== null) {
                analysis.AliasDeclarations.add(aliasIndex);
                FieldSecuritySQLGate.bind(analysis, analysis.Tokens[aliasIndex].Text, matchedEntities, restricted);
            }
        });
        for (const entity of analysis.Restricted) {
            const denied = GetDeniedServerOnlyFields(entity.Name);
            for (const field of entity.Fields) {
                if (denied.has(field.Name.trim().toLowerCase())) {
                    analysis.Denied.push({ Name: field.Name, Entity: entity });
                }
            }
        }
        return analysis;
    }

    /** Refuses positional ORDER BY (`ORDER BY 3`) on entities with active server-only fields. */
    private static findServerOnlySortByPosition(orderBy: string | null | undefined, context: FieldSecuritySQLContext): FieldSecurityViolation | null {
        const target = context?.TargetEntity;
        if (typeof orderBy !== 'string' || !target || GetDeniedServerOnlyFields(target.Name).size === 0) {
            return null;
        }
        const scan = ScanSQLForScreening(orderBy, context.Dialect);
        let depth = 0;
        let itemStart = true;
        for (const token of scan.Tokens) {
            if (itemStart && token.Kind === 'number') {
                return { Kind: 'WholeRow', Reference: `ORDER BY ${token.Text}`, Entity: target };
            }
            if (FieldSecuritySQLGate.isSymbol(token, '(')) {
                depth++;
                continue;
            }
            if (FieldSecuritySQLGate.isSymbol(token, ')')) {
                depth--;
            }
            itemStart = depth === 0 && FieldSecuritySQLGate.isSymbol(token, ',');
        }
        return null;
    }

    /** Records each relation the text names, its alias, and which of them are restricted. */
    private static bindRelations(analysis: SQLReadAnalysis, index: RelationIndex): void {
        analysis.Tokens.forEach((token, i) => {
            if (!FieldSecuritySQLGate.isName(token)) return;
            const entities = index.get(FoldIdentifier(token.Text));
            if (!entities) return;
            const restricted = entities.filter((e) => FieldSecuritySQLGate.addIfRestricted(analysis, e)).length > 0;
            FieldSecuritySQLGate.bind(analysis, token.Text, entities, restricted);
            if (!FieldSecuritySQLGate.isRelationDeclaration(analysis.Tokens, i)) return;
            analysis.RelationDeclarations.add(i);
            const aliasIndex = FieldSecuritySQLGate.aliasIndexAfter(analysis.Tokens, i);
            if (aliasIndex !== null) {
                analysis.AliasDeclarations.add(aliasIndex);
                FieldSecuritySQLGate.bind(analysis, analysis.Tokens[aliasIndex].Text, entities, restricted);
            }
        });
    }

    /** Binds a qualifier to entities. */
    private static bind(analysis: SQLReadAnalysis, name: string, entities: EntityInfo[], restricted: boolean): void {
        const key = FoldIdentifier(name);
        const bound = analysis.Bindings.get(key) ?? new Set<EntityInfo>();
        entities.forEach((e) => bound.add(e));
        analysis.Bindings.set(key, bound);
        if (restricted) analysis.RestrictedQualifiers.add(key);
    }

    /**
     * Whether the relation name at `i` declares a relation: it follows FROM, JOIN or APPLY, or a
     * comma in a FROM list, with any `schema .` / `database . schema .` qualifiers, a PostgreSQL
     * `ONLY`, and the parentheses of a parenthesized join skipped.
     */
    private static isRelationDeclaration(tokens: SQLScreeningToken[], i: number): boolean {
        let j = FieldSecuritySQLGate.qualifierStart(tokens, i) - 1;
        while (j >= 0 && (FieldSecuritySQLGate.isWord(tokens[j], 'only') || FieldSecuritySQLGate.isSymbol(tokens[j], '('))) {
            j--;
        }
        return FieldSecuritySQLGate.introducesRelation(tokens, j);
    }

    /** Whether the token at `j` is a FROM, JOIN or APPLY keyword, or a comma in a FROM/JOIN-ON list. */
    private static introducesRelation(tokens: SQLScreeningToken[], j: number): boolean {
        const token = tokens[j];
        if (!token) return false;
        if (token.Kind === 'word' && RELATION_KEYWORDS.has(token.Text.toLowerCase())) return true;
        if (FieldSecuritySQLGate.isSymbol(token, ',')) {
            const clause = FieldSecuritySQLGate.clauseAt(tokens, j);
            return clause === 'from' || clause === 'on';
        }
        return false;
    }

    /** The index of the first part of the dotted name that ends at `i` (`db . schema . name`). */
    private static qualifierStart(tokens: SQLScreeningToken[], i: number): number {
        let j = i;
        while (j >= 2 && FieldSecuritySQLGate.isSymbol(tokens[j - 1], '.') && FieldSecuritySQLGate.isName(tokens[j - 2])) {
            j -= 2;
        }
        return j;
    }

    /**
     * The clause keyword that governs the token at `i` at its own parenthesis depth: the nearest
     * preceding SELECT, FROM, JOIN, WHERE, ON, GROUP, ORDER or HAVING at that depth. Inside the
     * parentheses of a parenthesized join (`FROM (a x, b y)`) with no such keyword, `from`.
     */
    private static clauseAt(tokens: SQLScreeningToken[], i: number): string | null {
        let depth = 0;
        for (let j = i - 1; j >= 0; j--) {
            const token = tokens[j];
            if (FieldSecuritySQLGate.isSymbol(token, ')')) depth++;
            else if (FieldSecuritySQLGate.isSymbol(token, '(')) {
                if (depth === 0) return FieldSecuritySQLGate.opensJoinGroup(tokens, j) ? 'from' : null;
                depth--;
            } else if (depth === 0 && token.Kind === 'word') {
                // Skip qualified column identifiers (`t.order`, `t.from`).
                if (FieldSecuritySQLGate.isSymbol(tokens[j - 1], '.')) {
                    continue;
                }
                const word = token.Text.toLowerCase();
                // Skip `AS <keyword>` aliases only when `AS` itself is a real alias keyword (not `1 AS as` or `t.as`)
                // and never skip structural clause starters (`select`, `from`, `where`, `having`, `join`).
                const precededByRealAs =
                    FieldSecuritySQLGate.isWord(tokens[j - 1], 'as') &&
                    !FieldSecuritySQLGate.isWord(tokens[j - 2], 'as') &&
                    !FieldSecuritySQLGate.isSymbol(tokens[j - 2], '.');
                if (precededByRealAs && (word === 'order' || word === 'group' || word === 'on')) {
                    continue;
                }
                // Skip `FROM` that belongs to the `IS [NOT] DISTINCT FROM` predicate operator.
                if (
                    word === 'from' &&
                    FieldSecuritySQLGate.isWord(tokens[j - 1], 'distinct') &&
                    (FieldSecuritySQLGate.isWord(tokens[j - 2], 'is') || FieldSecuritySQLGate.isWord(tokens[j - 2], 'not'))
                ) {
                    continue;
                }
                if (word === 'join') return 'from';
                // `GROUP` / `ORDER` only open top-level clauses when followed by `BY` (not `WITHIN GROUP (...)` or bare aliases).
                if ((word === 'group' || word === 'order') && !FieldSecuritySQLGate.isWord(tokens[j + 1], 'by')) {
                    continue;
                }
                // `DISTINCT ON (...)` in PostgreSQL is part of the SELECT list, not a JOIN ON clause.
                if (word === 'on' && FieldSecuritySQLGate.isWord(tokens[j - 1], 'distinct')) {
                    continue;
                }
                if (['select', 'from', 'where', 'on', 'group', 'order', 'having'].includes(word)) return word;
            }
        }
        return null;
    }

    /** Whether the `(` at `j` opens a parenthesized join: it stands where a relation is declared. */
    private static opensJoinGroup(tokens: SQLScreeningToken[], j: number): boolean {
        let k = j - 1;
        while (k >= 0 && FieldSecuritySQLGate.isSymbol(tokens[k], '(')) k--;
        return FieldSecuritySQLGate.introducesRelation(tokens, k);
    }

    /**
     * The first relation the statement reads that is not a CTE and not the base view or base table
     * of a catalog entity, or a stored-procedure call; null when there is none. A name qualified by
     * a schema no entity of that name lives in, or by a database, is unknown; so is a function in
     * a relation position (`FROM f(…)`).
     */
    private static findUnknownRelation(tokens: SQLScreeningToken[], context: FieldSecuritySQLContext): string | null {
        const procedure = tokens.find(
            (t, i) => t.Kind === 'word' && PROCEDURE_CALL_WORDS.has(t.Text.toLowerCase()) && !FieldSecuritySQLGate.isSymbol(tokens[i - 1], '.'),
        );
        if (procedure) return procedure.Text;
        const index = FieldSecuritySQLGate.relationIndex(context.Catalog);
        const cteNames = FieldSecuritySQLGate.cteNames(tokens);
        for (let i = 0; i < tokens.length; i++) {
            if (!FieldSecuritySQLGate.isRelationTarget(tokens, i)) continue;
            if (FieldSecuritySQLGate.isKnownRelation(tokens, i, index, cteNames)) continue;
            if (context.AllowDeclaredRelations && FieldSecuritySQLGate.isSavedQueryOpenJson(tokens, i, context)) continue;
            if (context.AllowDeclaredRelations && FieldSecuritySQLGate.isCheckableDeclaredRelation(tokens, i, context)) continue;
            return tokens[i].Text;
        }
        return null;
    }

    /**
     * SQL Server's OPENJSON expands the input value into rows. Recognize just the bare
     * built-in in saved queries such as GetAgentRunTree. Keep scanning its argument
     * tokens for denied fields, whole-row reads and nested relations.
     */
    private static isSavedQueryOpenJson(tokens: SQLScreeningToken[], i: number, context: FieldSecuritySQLContext): boolean {
        return context.Dialect === 'sqlserver'
            && FieldSecuritySQLGate.isWord(tokens[i], 'openjson')
            && FieldSecuritySQLGate.isSymbol(tokens[i + 1], '(')
            && !FieldSecuritySQLGate.isSymbol(tokens[i - 1], '.');
    }

    /**
     * Whether the relation at `i` is a declared view or table function whose entities all exist and
     * carry no field denial for the user. Only then is what it returns safe without reading its body.
     */
    private static isCheckableDeclaredRelation(tokens: SQLScreeningToken[], i: number, context: FieldSecuritySQLContext): boolean {
        const declared = FieldSecuritySQLGate.declaredRelationAt(tokens, i);
        if (!declared) return false;
        const entities = FieldSecuritySQLGate.declaredRelationEntities(declared, context.Catalog);
        return !!entities && !FieldSecuritySQLGate.UserCarriesDenials(entities, context.User);
    }

    /**
     * The declaration of the relation whose last name part is at `i`, when it is a relation the
     * statement reads, qualified by exactly one schema, and declared under that schema.
     */
    private static declaredRelationAt(tokens: SQLScreeningToken[], i: number): DeclaredQueryRelation | undefined {
        if (!FieldSecuritySQLGate.isRelationTarget(tokens, i)) return undefined;
        if ((i - FieldSecuritySQLGate.qualifierStart(tokens, i)) / 2 !== 1) return undefined;
        return GetDeclaredQueryRelation(FoldIdentifier(tokens[i - 2].Text), FoldIdentifier(tokens[i].Text));
    }

    /** The catalog entities a declaration says it reads; null when one of them is not in the catalog. */
    private static declaredRelationEntities(declared: DeclaredQueryRelation, catalog: readonly EntityInfo[]): EntityInfo[] | null {
        const entities: EntityInfo[] = [];
        for (const name of declared.ReadsEntities) {
            const folded = name.trim().toLowerCase();
            const entity = catalog.find((e) => e.Name.trim().toLowerCase() === folded);
            if (!entity) return null;
            entities.push(entity);
        }
        return entities;
    }

    /**
     * Whether the name at `i` is the last part of a relation the statement reads: after FROM (of a
     * SELECT, not `EXTRACT(… FROM x)` or `IS DISTINCT FROM x`), JOIN, APPLY, a FROM-list comma or
     * PostgreSQL's `TABLE`, past qualifiers, `ONLY`, `LATERAL` and join-group parentheses.
     */
    private static isRelationTarget(tokens: SQLScreeningToken[], i: number): boolean {
        const token = tokens[i];
        if (!FieldSecuritySQLGate.isName(token) || FieldSecuritySQLGate.isSymbol(tokens[i + 1], '.')) return false;
        if (token.Kind === 'word' && NOT_RELATION_NAMES.has(token.Text.toLowerCase())) return false;
        let j = FieldSecuritySQLGate.qualifierStart(tokens, i) - 1;
        while (j >= 0 && (FieldSecuritySQLGate.isSymbol(tokens[j], '(') || FieldSecuritySQLGate.isRelationModifier(tokens[j]))) {
            j--;
        }
        if (FieldSecuritySQLGate.isWord(tokens[j], 'table')) return true;
        if (!FieldSecuritySQLGate.introducesRelation(tokens, j)) return false;
        return !FieldSecuritySQLGate.isWord(tokens[j], 'from') || FieldSecuritySQLGate.isSelectFrom(tokens, j);
    }

    /** Whether a token is `ONLY` or `LATERAL`. */
    private static isRelationModifier(token: SQLScreeningToken | undefined): boolean {
        return !!token && token.Kind === 'word' && RELATION_MODIFIERS.has(token.Text.toLowerCase());
    }

    /** Whether the FROM at `j` is a SELECT's FROM clause. */
    private static isSelectFrom(tokens: SQLScreeningToken[], j: number): boolean {
        const isDistinctFrom = FieldSecuritySQLGate.isWord(tokens[j - 1], 'distinct')
            && (FieldSecuritySQLGate.isWord(tokens[j - 2], 'is') || FieldSecuritySQLGate.isWord(tokens[j - 2], 'not'));
        return !isDistinctFrom && FieldSecuritySQLGate.clauseAt(tokens, j) === 'select';
    }

    /**
     * Whether the relation whose last name part is at `i` is a CTE or a catalog entity's base view
     * or base table, in that entity's schema when qualified.
     */
    private static isKnownRelation(tokens: SQLScreeningToken[], i: number, index: RelationIndex, cteNames: Set<string>): boolean {
        if (FieldSecuritySQLGate.isSymbol(tokens[i + 1], '(')) return false; // a table-valued function
        const name = FoldIdentifier(tokens[i].Text);
        const qualifierCount = (i - FieldSecuritySQLGate.qualifierStart(tokens, i)) / 2;
        if (qualifierCount === 0 && cteNames.has(name)) return true;
        const entities = index.get(name);
        if (!entities || qualifierCount > 1) return false;
        if (qualifierCount === 0) return true;
        const schema = FoldIdentifier(tokens[i - 2].Text);
        return entities.some((e) => typeof e.SchemaName === 'string' && FoldIdentifier(e.SchemaName) === schema);
    }

    /**
     * The folded names of the CTEs a statement defines: a name after WITH, RECURSIVE or a comma
     * that is followed by an optional column list, AS, an optional `[NOT] MATERIALIZED`, and `(`.
     */
    private static cteNames(tokens: SQLScreeningToken[]): Set<string> {
        const names = new Set<string>();
        tokens.forEach((token, i) => {
            const before = tokens[i - 1];
            const introduced = FieldSecuritySQLGate.isWord(before, 'with') || FieldSecuritySQLGate.isWord(before, 'recursive')
                || FieldSecuritySQLGate.isSymbol(before, ',');
            if (introduced && FieldSecuritySQLGate.isName(token) && FieldSecuritySQLGate.opensCTEBody(tokens, i + 1)) {
                names.add(FoldIdentifier(token.Text));
            }
        });
        return names;
    }

    /** Whether the tokens from `j` are `[(columns)] AS [NOT] [MATERIALIZED] (`. */
    private static opensCTEBody(tokens: SQLScreeningToken[], j: number): boolean {
        let k = j;
        if (FieldSecuritySQLGate.isSymbol(tokens[k], '(')) {
            const close = FieldSecuritySQLGate.closingParen(tokens, k);
            if (close === -1) return false;
            k = close + 1;
        }
        if (!FieldSecuritySQLGate.isWord(tokens[k], 'as')) return false;
        k++;
        if (FieldSecuritySQLGate.isWord(tokens[k], 'not')) k++;
        if (FieldSecuritySQLGate.isWord(tokens[k], 'materialized')) k++;
        return FieldSecuritySQLGate.isSymbol(tokens[k], '(');
    }

    /** The index of the `)` that closes the `(` at `open`, or -1. */
    private static closingParen(tokens: SQLScreeningToken[], open: number): number {
        let depth = 0;
        for (let k = open; k < tokens.length; k++) {
            if (FieldSecuritySQLGate.isSymbol(tokens[k], '(')) depth++;
            else if (FieldSecuritySQLGate.isSymbol(tokens[k], ')') && --depth === 0) return k;
        }
        return -1;
    }

    /**
     * Whether the body of the `EXISTS (` whose parenthesis is at `open` has, at its own depth, a
     * word that makes a `SELECT *` there read column values ({@link EXISTS_ROW_READING_WORDS}).
     * An unclosed body counts as one that does.
     */
    private static existsBodyReadsRows(tokens: SQLScreeningToken[], open: number): boolean {
        const close = FieldSecuritySQLGate.closingParen(tokens, open);
        if (close === -1) return true;
        let depth = 0;
        for (let k = open + 1; k < close; k++) {
            const token = tokens[k];
            if (FieldSecuritySQLGate.isSymbol(token, '(')) depth++;
            else if (FieldSecuritySQLGate.isSymbol(token, ')')) depth--;
            else if (depth === 0 && token.Kind === 'word' && EXISTS_ROW_READING_WORDS.has(token.Text.toLowerCase())) return true;
        }
        return false;
    }

    /** The index of the alias after the relation at `i` (`x a`, `x AS a`), or null. */
    private static aliasIndexAfter(tokens: SQLScreeningToken[], i: number): number | null {
        let j = i + 1;
        if (FieldSecuritySQLGate.isWord(tokens[j], 'as')) j++;
        const candidate = tokens[j];
        if (!candidate) return null;
        if (candidate.Kind === 'identifier') return j;
        return candidate.Kind === 'word' && !ALIAS_STOP_WORDS.has(candidate.Text.toLowerCase()) ? j : null;
    }

    /** The first reference to a denied field, honoring qualifiers that bind to known entities. */
    private static findDeniedReference(analysis: SQLReadAnalysis): FieldSecurityViolation | null {
        for (let i = 0; i < analysis.Tokens.length; i++) {
            const token = analysis.Tokens[i];
            if (!FieldSecuritySQLGate.isName(token) || analysis.RelationDeclarations.has(i) || analysis.AliasDeclarations.has(i)) continue;
            if (!FieldSecuritySQLGate.isSymbol(analysis.Tokens[i - 1], '.') && FieldSecuritySQLGate.isParameterToken(analysis, i)) continue;
            const candidates = FieldSecuritySQLGate.candidatesFor(analysis, i);
            const hit = candidates.find((d) => ReferenceMayNameField(token.Text, d.Name));
            if (hit) {
                return { Kind: 'DeniedField', Reference: FieldSecuritySQLGate.reportedName(analysis.SQL, token, analysis.Context.Dialect), Entity: hit.Entity };
            }
        }
        return null;
    }

    /**
     * The denied names a reference at `i` could reach: those of the entities its qualifier binds to,
     * or every restricted entity's when it is unqualified or its qualifier is unknown.
     */
    private static candidatesFor(analysis: SQLReadAnalysis, i: number): DeniedName[] {
        const dot = analysis.Tokens[i - 1];
        const qualifier = analysis.Tokens[i - 2];
        if (!FieldSecuritySQLGate.isSymbol(dot, '.') || !FieldSecuritySQLGate.isName(qualifier)) {
            return analysis.Denied;
        }
        const bound = analysis.Bindings.get(FoldIdentifier(qualifier.Text));
        return bound ? analysis.Denied.filter((d) => bound.has(d.Entity)) : analysis.Denied;
    }

    /**
     * A sort item of `orderBy` that is a column position, as a whole-row violation, or null. Only
     * for a user denied a field on the target entity. An item counts when its first token, inside
     * any opening parentheses, is a number.
     */
    private static findSortByPosition(orderBy: string | null | undefined, context: FieldSecuritySQLContext): FieldSecurityViolation | null {
        const target = context?.TargetEntity;
        if (typeof orderBy !== 'string' || !context.User || !target || !FieldSecuritySQLGate.UserCarriesDenials([target], context.User)) {
            return null;
        }
        const scan = ScanSQLForScreening(orderBy, context.Dialect);
        let depth = 0;
        let itemStart = true;
        for (const token of scan.Tokens) {
            if (itemStart && token.Kind === 'number') {
                return { Kind: 'WholeRow', Reference: `ORDER BY ${token.Text}`, Entity: target };
            }
            if (FieldSecuritySQLGate.isSymbol(token, '(')) {
                depth++;
                continue;
            }
            if (FieldSecuritySQLGate.isSymbol(token, ')')) {
                depth--;
            }
            itemStart = depth === 0 && FieldSecuritySQLGate.isSymbol(token, ',');
        }
        return null;
    }

    /** The first whole-row construct, or null. */
    private static findWholeRowConstruct(analysis: SQLReadAnalysis): FieldSecurityViolation | null {
        const tokens = analysis.Tokens;
        for (let i = 0; i < tokens.length; i++) {
            const construct = FieldSecuritySQLGate.wholeRowConstructAt(analysis, i);
            if (construct) {
                return { Kind: 'WholeRow', Reference: construct, Entity: [...analysis.Restricted][0] ?? null };
            }
        }
        return null;
    }

    /** The whole-row construct that starts at token `i`, or null. */
    private static wholeRowConstructAt(analysis: SQLReadAnalysis, i: number): string | null {
        const tokens = analysis.Tokens;
        const token = tokens[i];
        if (FieldSecuritySQLGate.isWord(token, 'for') && (FieldSecuritySQLGate.isWord(tokens[i + 1], 'json') || FieldSecuritySQLGate.isWord(tokens[i + 1], 'xml'))) {
            return `FOR ${tokens[i + 1].Text.toUpperCase()}`;
        }
        if (FieldSecuritySQLGate.isWord(token, 'natural')) {
            return 'NATURAL JOIN';
        }
        if (FieldSecuritySQLGate.isSymbol(token, '*')) {
            return FieldSecuritySQLGate.starConstruct(analysis, i);
        }
        return FieldSecuritySQLGate.relationValueConstruct(analysis, i);
    }

    /**
     * What a `*` at `i` reads: null for a multiplication, `COUNT(*)`, `EXISTS (SELECT *` whose body
     * has no set operation or row-picking ORDER BY at its own depth, `alias.*` whose alias binds
     * only to entities the user is denied nothing on, or a projection star
     * ({@link FieldSecuritySQLContext.ProjectionStarOffsets}).
     */
    private static starConstruct(analysis: SQLReadAnalysis, i: number): string | null {
        const tokens = analysis.Tokens;
        if (analysis.Context.ProjectionStarOffsets?.has(tokens[i].Start)) {
            return null; // a projection star: its denied columns are dropped from the result instead
        }
        const prev = tokens[i - 1];
        if (FieldSecuritySQLGate.isSymbol(prev, '.')) {
            const qualifier = tokens[i - 2];
            const bound = FieldSecuritySQLGate.isName(qualifier) ? analysis.Bindings.get(FoldIdentifier(qualifier.Text)) : undefined;
            const unrestricted = !!bound && [...bound].every((e) => !analysis.Restricted.has(e));
            return unrestricted ? null : 'alias.*';
        }
        if (FieldSecuritySQLGate.isSymbol(prev, '(')) {
            const fn = tokens[i - 2];
            return fn?.Kind === 'word' && ROW_COUNT_FUNCTIONS.has(fn.Text.toLowerCase()) ? null : `${fn?.Text?.toUpperCase() ?? ''}(*)`;
        }
        if (FieldSecuritySQLGate.isWord(prev, 'select') && FieldSecuritySQLGate.isSymbol(tokens[i - 2], '(') && FieldSecuritySQLGate.isWord(tokens[i - 3], 'exists')) {
            return FieldSecuritySQLGate.existsBodyReadsRows(tokens, i - 2) ? 'SELECT * compared or ordered inside EXISTS' : null;
        }
        return FieldSecuritySQLGate.endsOperand(prev) && FieldSecuritySQLGate.startsOperand(tokens[i + 1]) ? null : 'SELECT *';
    }

    /**
     * A restricted relation name or alias used other than as a declaration or a qualifier (`x.`):
     * a whole-row value on PostgreSQL, or a column alias list after the declaration.
     */
    private static relationValueConstruct(analysis: SQLReadAnalysis, i: number): string | null {
        const token = analysis.Tokens[i];
        if (!FieldSecuritySQLGate.isName(token) || FieldSecuritySQLGate.isParameterToken(analysis, i) || !analysis.RestrictedQualifiers.has(FoldIdentifier(token.Text))) {
            return null;
        }
        const next = analysis.Tokens[i + 1];
        if (analysis.AliasDeclarations.has(i)) {
            return FieldSecuritySQLGate.isSymbol(next, '(') ? 'column alias list' : null;
        }
        if (analysis.RelationDeclarations.has(i) || FieldSecuritySQLGate.isSymbol(next, '.')) {
            return null;
        }
        return `whole-row reference '${token.Text}'`;
    }

    /**
     * True when the word token at `i` is a `@paramName` placeholder rather than a column or
     * relation reference. On SQL Server `ScanSQLForScreening` lexes `@paramName` as a single word
     * starting with `@` (always a T-SQL variable); on PostgreSQL `@` is the unary absolute-value
     * operator (`@salary` evaluates `abs(salary)`), so an adjacent `'@'` symbol + word token is
     * treated as a parameter placeholder only when `analysis.Context.ParameterNames` contains that
     * parameter name, it is not bracketed as `[@name]`, and its surrounding characters match a
     * standalone `@paramName` word token in `SqlTokens.Lex`.
     */
    private static isParameterToken(analysis: SQLReadAnalysis, i: number): boolean {
        const tokens = analysis.Tokens;
        const token = tokens[i];
        if (!token || token.Kind !== 'word') return false;
        if (token.Text.startsWith('@')) return true;
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(token.Text)) return false;
        if (!analysis.Context.ParameterNames?.has(token.Text)) return false;
        const prev = tokens[i - 1];
        const prev2 = tokens[i - 2];
        const next = tokens[i + 1];
        if (!FieldSecuritySQLGate.isSymbol(prev, '@') || prev.End !== token.Start) return false;
        // BindExtraFilterParameters skips `[@name]`, so it never becomes a bound parameter.
        const bracketed = FieldSecuritySQLGate.isSymbol(prev2, '[') && prev2.End === prev.Start
            && FieldSecuritySQLGate.isSymbol(next, ']') && token.End === next.Start;
        if (bracketed || (FieldSecuritySQLGate.isSymbol(prev2, '@') && prev2.End === prev.Start)) return false;
        const charBeforeAt = prev.Start > 0 ? analysis.SQL[prev.Start - 1] : '';
        if (/[A-Za-z0-9_$\u0080-\uffff@#]/.test(charBeforeAt)) return false;
        const charAfterWord = token.End < analysis.SQL.length ? analysis.SQL[token.End] : '';
        if (/[A-Za-z0-9_$\u0080-\uffff@#]/.test(charAfterWord)) return false;
        return true;
    }

    /** Whether a token can end the left operand of a multiplication. */
    private static endsOperand(token: SQLScreeningToken | undefined): boolean {
        if (!token) return false;
        if (token.Kind === 'word') return !SELECT_LIST_WORDS.has(token.Text.toLowerCase());
        return token.Kind !== 'symbol' || token.Text === ')';
    }

    /** Whether a token can start the right operand of a multiplication. */
    private static startsOperand(token: SQLScreeningToken | undefined): boolean {
        if (!token) return false;
        if (token.Kind === 'word') return !CLAUSE_WORDS.has(token.Text.toLowerCase());
        return token.Kind !== 'symbol' || ['(', '-', '+', '~'].includes(token.Text);
    }

    /**
     * The name a "no such column" error would give for `name` as `sql` writes it, so a denied
     * column is reported exactly as an unknown one. On PostgreSQL, MJ quotes a capitalized or
     * dot-qualified word before the database sees it (`AutoQuoteLeavesWordBare`), so the error
     * names such a word as written; a word left bare is folded to lower case. A quoted name, and
     * every name on SQL Server, is reported as written. The first token spelled `name` decides.
     *
     * @param sql The caller's SQL
     * @param name The reference as the database reads it
     * @param dialect The dialect the SQL runs under
     */
    public static ReportedColumnName(sql: string, name: string, dialect: SQLScreeningDialect): string {
        const token = ScanSQLForScreening(sql, dialect).Tokens.find((t) => t.Text === name);
        return token ? FieldSecuritySQLGate.reportedName(sql, token, dialect) : name;
    }

    /** A reference's name as {@link ReportedColumnName} gives it. */
    private static reportedName(sql: string, token: SQLScreeningToken, dialect: SQLScreeningDialect): string {
        if (dialect !== 'postgresql' || token.Kind !== 'word' || !AutoQuoteLeavesWordBare(sql, token.Start, token.End)) {
            return token.Text;
        }
        return token.Text.replace(/[A-Z]/g, (c) => c.toLowerCase());
    }

    private static isName(token: SQLScreeningToken | undefined): token is SQLScreeningToken {
        return !!token && (token.Kind === 'word' || token.Kind === 'identifier');
    }

    private static isWord(token: SQLScreeningToken | undefined, word: string): boolean {
        return !!token && token.Kind === 'word' && token.Text.toLowerCase() === word;
    }

    private static isSymbol(token: SQLScreeningToken | undefined, symbol: string): boolean {
        return !!token && token.Kind === 'symbol' && token.Text === symbol;
    }

    /** Folded base view and base table names of every entity in the catalog. */
    private static relationIndex(catalog: readonly EntityInfo[]): RelationIndex {
        const cached = relationIndexCache.get(catalog);
        if (cached && cached.Length === catalog.length) {
            return cached.Index;
        }
        const index: RelationIndex = new Map();
        for (const entity of catalog) {
            for (const name of new Set([entity.BaseView, entity.BaseTable].filter((n): n is string => typeof n === 'string' && n.trim().length > 0))) {
                const key = FoldIdentifier(name);
                index.set(key, [...(index.get(key) ?? []), entity]);
            }
        }
        relationIndexCache.set(catalog, { Length: catalog.length, Index: index });
        return index;
    }
}

/**
 * An identifier reduced to the form a database collation may compare it in: Unicode compatibility
 * decomposition (a KELVIN SIGN reads as `K`, a full-width letter as its ASCII form), accents and
 * other combining marks removed, control, format and default-ignorable characters (zero-width
 * joiners, direction marks, a soft hyphen) removed, case folded through upper case (`ß` and `ẞ` both read `ss`, a
 * final `ς` reads `σ`), and surrounding spaces trimmed.
 */
export function FoldIdentifier(name: string): string {
    return name.normalize('NFKD').replace(/[\p{M}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').toLowerCase().toUpperCase().toLowerCase().trim();
}

/**
 * Whether a reference as written may name `fieldName` on some database: by the rule
 * `IdentifierMatches` states, or when both fold to the same form ({@link FoldIdentifier}). Looser
 * than any collation, so a security check that refuses on it never lets through a reference the
 * database would resolve to the field.
 */
export function ReferenceMayNameField(reference: string, fieldName: string): boolean {
    return IdentifierMatches(reference, fieldName) || FoldIdentifier(reference) === FoldIdentifier(fieldName);
}

/** The message for a whole-row construct refused for a user carrying field denials. */
export function FieldSecurityWholeRowMessage(construct: string, entityName: string): string {
    return `SQL that reads entity '${entityName}' may not read whole rows (${construct}) — name each column it reads.`;
}

/** The message for SQL that could not be read well enough to check against field permissions. */
export function FieldSecurityUnresolvableSQLMessage(entityName: string): string {
    return `SQL that reads entity '${entityName}' could not be checked against your field permissions — rewrite it so it reads as plain SQL.`;
}
