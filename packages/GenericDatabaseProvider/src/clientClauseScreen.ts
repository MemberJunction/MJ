import {
    EntityPermissionType,
    GetSystemUserLookup,
    IsPlatformSQL,
    IsPostRunViewProtectedEntity,
    IsRecordChangesEntity,
    type EntityInfo,
    type PlatformSQL,
    type UserInfo
} from '@memberjunction/core';
import { MarkClientSafeRefusal } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { FindForbiddenFunctionCalls, IsKeyword, LexSQL, SignificantTokens, SQLParser, type SQLLexToken } from '@memberjunction/sql-parser';
import { IdentifierMatches, PostgreSQLDialect, SQLServerDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';

/** A client-supplied SQL fragment: plain text, or a set of per-platform variants. */
export type ClientClauseText = string | PlatformSQL | null | undefined;

/** The SQL fragments a RunView request can carry from a client. */
export interface ClientViewClauseSet {
    ExtraFilter?: ClientClauseText;
    OrderBy?: ClientClauseText;
    OverrideExcludeFilter?: ClientClauseText;
}

/**
 * The entity base views a client fragment may read. `Qualified` is keyed by `schema.view`, `Bare`
 * by view name alone; a bare name that exists in more than one schema maps to `null`.
 */
export interface EntityBaseViewAllowList {
    Qualified: Map<string, EntityInfo>;
    Bare: Map<string, EntityInfo | null>;
}

/**
 * A provider that screens client SQL clauses with {@link ClientClauseScreen} against its own
 * entities and dialect. `GenericDatabaseProvider` is one; server code that hands client SQL text
 * to RunView outside the API entry points asks its provider through this.
 */
export interface ClientClauseScreeningProvider {
    ScreenClientClause(clause: string | null | undefined, label: string, contextUser?: UserInfo, entityInfo?: EntityInfo): void;
}

/** Options for {@link ClientClauseScreen.AssertClauseUsesEntityBaseViews}. */
export interface ClientClauseScreenOptions {
    /**
     * Leaves text the parser cannot read to the caller instead of refusing it. For a clause the
     * provider checks again per item (an aggregate expression), that per-item check refuses it.
     */
    LeaveUnparseableToProvider?: boolean;
    /**
     * The entity whose view the clause filters or sorts. Its columns can be named without a
     * qualifier, so {@link ClientClauseScreen.AssertNoRestrictedColumns} checks the clause against it.
     */
    TargetEntity?: EntityInfo | null;
}

/** The `MJ: Record Changes` columns a client filter or sort may not name. */
const RECORD_CHANGE_PAYLOAD_COLUMNS: readonly string[] = ['ChangesJSON', 'FullRecordJSON', 'ChangesDescription'];

/** A character other than printable ASCII, a tab or a line break. */
const NON_PLAIN_ASCII = /[^\t\n\r\x20-\x7E]/;

/** True when `provider` can screen client SQL clauses. */
export function IsClientClauseScreeningProvider(provider: object | null | undefined): provider is ClientClauseScreeningProvider {
    return !!provider && 'ScreenClientClause' in provider && typeof provider.ScreenClientClause === 'function';
}

/** One FROM item a parsed statement reads: a table or view, or a table function. */
export interface StatementRelation {
    /**
     * The schema of the table or function as written, without quotes; empty when unqualified. A
     * three-part name keeps its database (`database.schema`), so it never matches a view in this
     * database.
     */
    SchemaName: string;
    /** The table or view name without quotes; empty when the item is not a table or view. */
    TableName: string;
    /** The table function's name; empty when the item is not a function call. */
    FunctionName: string;
    /**
     * True when the item names a CTE that is in scope where it is read: an unqualified name that
     * matches, by the dialect's identifier rules, a CTE declared by its own SELECT or an enclosing
     * one. A schema, `dbo` included, always makes the item a real table or view.
     */
    IsCTEReference: boolean;
}

/** What {@link ClientClauseScreen.CollectStatementReads} found in a parse tree. */
export interface StatementReads {
    /** Every FROM item, repeats included. Derived tables and VALUES lists add none of their own. */
    Relations: StatementRelation[];
    /** The SELECT nodes in the tree, each counted once. */
    SelectCount: number;
}

/**
 * How a dialect matches a FROM item to a CTE. Each function returns the name as the dialect
 * compares it, or null when the screen cannot tell.
 */
interface CTENameRules {
    /** The name a CTE declares, from its name node in the parse tree. */
    DeclaredName(node: unknown): string | null;
    /** The name an unqualified FROM item reads, from its text in the parse tree. */
    ReferenceName(text: string): string | null;
    /** Whether a CTE body sees its own CTE without RECURSIVE (SQL Server). */
    BodySeesItself: boolean;
}

/** The state of one walk of a parse tree. */
interface StatementWalk {
    Reads: StatementReads;
    Visited: WeakSet<object>;
    Aliases: ReadonlyMap<string, string> | null;
    Names: CTENameRules;
    /** A FROM item node to leave out (the clause screen's parse wrapper). */
    Skip: object | undefined;
    /** Each CTE name the walk has met, with the number of CTEs of that name in scope at the current node. */
    InScope: Map<string, number>;
}

/** One variant of a clause, with the dialect it would run under. */
interface ClauseVariant {
    Text: string;
    Dialect: SQLParserDialect;
}

/**
 * SECURITY — screens for SQL text that a client (or a client-saved record) supplies to RunView.
 *
 * {@link ClientClauseScreen.AssertClauseUsesEntityBaseViews} is the full screen: one statement,
 * parsed as a read-only fragment, that calls no function the dialect forbids in caller SQL and
 * whose table references are only entity base views the acting user can read unscoped (no row
 * filter). Base tables and system catalogs are refused. Apply it at every
 * point where client text enters RunView: the GraphQL and REST entry points, ad-hoc list sources,
 * and the clauses a saved view stores (at save and when the view runs).
 *
 * {@link ClientClauseScreen.AssertSingleStatementFragment} is the light check the provider runs on
 * every RunView, server-internal ones included: no statement separator and no comment outside a
 * literal or quoted identifier. It cannot refuse a legitimate fragment, so it is safe for callers
 * whose filters the full screen would refuse (base tables, entities the acting user cannot read).
 *
 * Both use dialect-aware lexing, so a quote inside a bracket identifier (`[a']`) or a PostgreSQL
 * `E'\''` string cannot hide a statement the way it hides one from the keyword denylist.
 */
export class ClientClauseScreen {
    /**
     * Built-in table functions that read only their arguments. A subquery may use one in its FROM
     * when the name is unqualified; a subquery inside its arguments is screened like any other.
     */
    private static readonly ARGUMENT_ONLY_TABLE_FUNCTIONS = new Set<string>([
        'string_split', 'openjson', 'generate_series', 'unnest', 'regexp_split_to_table', 'string_to_table',
        'json_array_elements', 'json_array_elements_text', 'jsonb_array_elements', 'jsonb_array_elements_text',
        'json_each', 'json_each_text', 'jsonb_each', 'jsonb_each_text',
    ]);

    private static readonly WRITE_NODE_TYPES = new Set<string>([
        'insert', 'update', 'delete', 'merge', 'replace', 'drop', 'create', 'alter', 'truncate',
        'rename', 'call', 'exec', 'execute', 'grant', 'revoke', 'use', 'load', 'copy', 'do',
    ]);

    /**
     * The parser dialect for a provider: from its `PlatformKey` when it has one, otherwise from its
     * class name. Defaults to SQL Server.
     */
    public static DialectFor(provider?: object | null): SQLParserDialect {
        const platform = provider && 'PlatformKey' in provider && typeof provider.PlatformKey === 'string' ? provider.PlatformKey : undefined;
        const name = platform ?? provider?.constructor?.name ?? '';
        return /postgres/i.test(name) ? new PostgreSQLDialect() : new SQLServerDialect();
    }

    /**
     * The full screen for one client clause fragment; throws when it refuses. The label `OrderBy`
     * screens the text as an ORDER BY list; any other label screens it as a WHERE predicate. When
     * `user` is given, every entity the fragment reads must be readable by that user, unscoped
     * ({@link AssertUnscopedRead}). That includes the entity the clause filters: a subquery over
     * its base view is outside the row filter RunView applies to the outer query.
     *
     * The reads come from a walk of the whole parse tree ({@link CollectStatementReads}), and the
     * clause is refused when that walk does not account for every SELECT in the text
     * ({@link AssertEverySelectAccountedFor}). Only the parse wrapper's own FROM item is skipped,
     * and no CTE reference is exempt. A name reserved for the parser
     * ({@link AssertNoIdentifierAliasNames}) and a call to a function the dialect forbids
     * ({@link AssertNoForbiddenFunctionCalls}) are refused first.
     *
     * With `LeaveUnparseableToProvider`, text the parser cannot read returns without a refusal;
     * the caller's own per-item check must refuse it instead.
     */
    public static AssertClauseUsesEntityBaseViews(
        clause: string | null | undefined,
        label: string,
        entities: readonly EntityInfo[],
        dialect: SQLParserDialect,
        user?: UserInfo,
        options?: ClientClauseScreenOptions,
    ): void {
        if (!clause?.trim()) return;
        if (SQLParser.HasStackedStatements(clause, dialect)) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: multiple statements are not permitted in client-supplied filters`));
        }

        const fragment = ClientClauseScreen.toDialectQuoting(clause, dialect);
        ClientClauseScreen.AssertNoIdentifierAliasNames(fragment, dialect, label);
        ClientClauseScreen.AssertNoForbiddenFunctionCalls(fragment, dialect, label);
        ClientClauseScreen.AssertNoRestrictedColumns(options?.TargetEntity, fragment, dialect, label, user);
        const wrapped =
            label === 'OrderBy'
                ? `SELECT 1 FROM __mj_clause_screen ORDER BY ${fragment}`
                : `SELECT 1 FROM __mj_clause_screen WHERE (${fragment})`;
        const parser = new SQLParser(wrapped, dialect);
        if (!parser.IsValid && options?.LeaveUnparseableToProvider) return;
        if (!parser.IsValid || parser.HasWriteStatement || parser.StatementKind !== 'select') {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: not a safe read-only filter fragment — refusing under uncertainty`));
        }
        if (ClientClauseScreen.AstContainsWriteNode(parser.AST)) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: write/DDL nested in a subquery is not permitted`));
        }

        const reads = ClientClauseScreen.CollectStatementReads(parser, ClientClauseScreen.wrapperFromItem(parser.AST));
        ClientClauseScreen.AssertEverySelectAccountedFor(wrapped, dialect, reads, label);
        const allowed = ClientClauseScreen.BuildEntityBaseViewAllowList(entities);
        for (const relation of reads.Relations) {
            const entity = ClientClauseScreen.AssertRelationReadable(allowed, relation, label, user);
            if (entity && user) ClientClauseScreen.AssertUnscopedRead(entity, user, label);
        }
    }

    /**
     * Applies {@link AssertClauseUsesEntityBaseViews} to every clause of a RunView request. A
     * platform-specific clause has every variant screened, each under its own platform's dialect.
     */
    public static ScreenViewClauses(
        clauses: ClientViewClauseSet,
        entities: readonly EntityInfo[],
        dialect: SQLParserDialect,
        user: UserInfo | undefined,
        targetEntity: EntityInfo | null | undefined,
    ): void {
        const labelled: Array<[string, ClientClauseText]> = [
            ['ExtraFilter', clauses.ExtraFilter],
            ['OrderBy', clauses.OrderBy],
            ['OverrideExcludeFilter', clauses.OverrideExcludeFilter],
        ];
        for (const [label, value] of labelled) {
            for (const variant of ClientClauseScreen.clauseVariants(value, label, dialect)) {
                ClientClauseScreen.AssertClauseUsesEntityBaseViews(variant.Text, label, entities, variant.Dialect, user, { TargetEntity: targetEntity });
            }
        }
    }

    /**
     * Refuses a statement separator or a comment outside literals and quoted identifiers. A filter
     * or sort fragment never needs either, so this cannot refuse a legitimate clause.
     */
    public static AssertSingleStatementFragment(clause: string | null | undefined, label: string, dialect: SQLParserDialect): void {
        if (clause == null || clause === '') return;
        if (typeof clause !== 'string') {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: expected SQL text`));
        }
        const token = LexSQL(clause, dialect).find((t) => t.Kind === 'semicolon' || t.Kind === 'comment');
        if (token) {
            const found = token.Kind === 'semicolon' ? 'statement separators' : 'comments';
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: ${found} are not permitted in a filter or sort clause`));
        }
    }

    /**
     * Refuses an identifier, quoted or bare, in the form of a name the SQL parser gives a bracket
     * identifier it renames ({@link SQLParser.IsIdentifierAliasName}), in any case. Those names are
     * reserved for the parser, so client SQL may not use them.
     */
    public static AssertNoIdentifierAliasNames(sql: string, dialect: SQLParserDialect, label: string): void {
        const token = LexSQL(sql, dialect).find(
            (t) => (t.Kind === 'word' || t.Kind === 'identifier') && SQLParser.IsIdentifierAliasName(ClientClauseScreen.StripIdentifierQuotes(t.Text).trim()),
        );
        if (token) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: '${token.Text}' is a name reserved for the SQL parser — use another name`));
        }
    }

    /**
     * Refuses a call to a function the dialect forbids in caller-supplied SQL
     * ({@link SQLParserDialect.CallerSQLForbiddenFunctions}). Such a function runs SQL given as a
     * string, reads files or other databases, acts on the server, or pauses the query, so the
     * table check cannot see what it reads.
     */
    public static AssertNoForbiddenFunctionCalls(sql: string, dialect: SQLParserDialect, label: string): void {
        const forbidden = FindForbiddenFunctionCalls(sql, dialect);
        if (forbidden.length > 0) {
            throw MarkClientSafeRefusal(new Error(
                `Invalid ${label}: may not call ${forbidden.join(', ')} — such a function runs SQL given as a string, reads files or other databases, acts on the server, or pauses the query, so what it reads cannot be checked`,
            ));
        }
    }

    /** True when a parsed AST contains a write or DDL node at any depth. */
    public static AstContainsWriteNode(node: unknown): boolean {
        if (!node || typeof node !== 'object') return false;
        if (Array.isArray(node)) return node.some((n) => ClientClauseScreen.AstContainsWriteNode(n));
        const obj = node as Record<string, unknown>;
        const type = obj.type;
        if (typeof type === 'string' && ClientClauseScreen.WRITE_NODE_TYPES.has(type.toLowerCase())) {
            return true;
        }
        return Object.values(obj).some((v) => ClientClauseScreen.AstContainsWriteNode(v));
    }

    /** Removes the bracket, double-quote or backtick quoting around one identifier. */
    public static StripIdentifierQuotes(name: string | null | undefined): string {
        if (!name) return '';
        return name.replace(/^\[|\]$/g, '').replace(/^"|"$/g, '').replace(/^`|`$/g, '');
    }

    /** True for a reference written with no schema. A schema, `dbo` included, is matched as written. */
    public static IsUnqualifiedSchema(schema: string): boolean {
        return !schema;
    }

    /** Builds the base-view allow-list for a set of entities. */
    public static BuildEntityBaseViewAllowList(entities: readonly EntityInfo[]): EntityBaseViewAllowList {
        const qualified = new Map<string, EntityInfo>();
        const bare = new Map<string, EntityInfo | null>();
        for (const e of entities) {
            const view = ClientClauseScreen.StripIdentifierQuotes(e.BaseView);
            if (!view) continue;
            const schema = ClientClauseScreen.StripIdentifierQuotes(e.SchemaName);
            const bareKey = view.toLowerCase();
            bare.set(bareKey, bare.has(bareKey) ? null : e);
            if (schema) qualified.set(`${schema}.${view}`.toLowerCase(), e);
        }
        return { Qualified: qualified, Bare: bare };
    }

    /**
     * Resolves a table reference against the allow-list and returns its entity; throws when it is
     * not an entity base view, or when `user` is given and lacks CanRead on that entity.
     *
     * A schema-qualified reference, `dbo` included, must match an entity in that exact schema. An
     * unqualified one resolves only when the view name is unique across schemas, because the
     * database's default-schema resolution, not this screen, would pick which view runs.
     */
    public static AssertTableRefReadable(
        allowed: EntityBaseViewAllowList,
        schema: string,
        table: string,
        label: string,
        user?: UserInfo,
    ): EntityInfo {
        const entity = ClientClauseScreen.IsUnqualifiedSchema(schema)
            ? allowed.Bare.get(table.toLowerCase())
            : allowed.Qualified.get(`${schema}.${table}`.toLowerCase());
        const reference = `${schema ? schema + '.' : ''}${table}`;
        if (entity === null) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: '${table}' is a base view in more than one schema — qualify it with its schema`));
        }
        if (!entity) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: subquery must use an entity base view, not '${reference}'`));
        }
        if (user && !entity.GetUserPermisions(user).CanRead) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: you do not have read permission on entity '${entity.Name}' referenced by '${reference}'`));
        }
        return entity;
    }

    /**
     * Whether `user` is the MJ system user the server registered with `SetSystemUserLookup`. False
     * when no lookup is registered, it has no user, or it does not answer synchronously.
     */
    public static IsSystemUser(user: UserInfo): boolean {
        const systemUser = GetSystemUserLookup()?.();
        if (!systemUser || systemUser instanceof Promise) return false;
        return UUIDsEqual(systemUser.ID, user.ID);
    }

    /**
     * Refuses a filter or sort on `MJ: Record Changes` that names `ChangesJSON`, `FullRecordJSON` or
     * `ChangesDescription`, for every caller except the system user. A name is matched in any case,
     * bracketed or quoted, and with or without a qualifier (`rc.FullRecordJSON`); text inside a
     * string literal is not a name. Outside string literals the clause may use only printable ASCII
     * characters, tabs and line breaks. Filter on Entity, EntityID, RecordID, Type or ChangedAt instead.
     */
    public static AssertNoRestrictedColumns(
        target: EntityInfo | null | undefined,
        clause: string,
        dialect: SQLParserDialect,
        label: string,
        user: UserInfo | undefined,
    ): void {
        if (!target || !IsRecordChangesEntity(target) || (user && ClientClauseScreen.IsSystemUser(user))) return;
        const names = [...RECORD_CHANGE_PAYLOAD_COLUMNS, target.BaseView].filter(Boolean);
        const tokens = LexSQL(clause, dialect);
        const refused = tokens.find(
            (t, i) =>
                ((t.Kind === 'word' || t.Kind === 'identifier') && names.some((n) => ClientClauseScreen.namesColumn(t.Text, n))) ||
                (t.Kind !== 'string' && NON_PLAIN_ASCII.test(t.Text)) ||
                (t.Kind === 'operator' && t.Text === '*') ||
                (t.Kind === 'number' && label === 'OrderBy') ||
                ClientClauseScreen.isUnicodeEscapePrefix(t, tokens[i + 1]),
        );
        if (refused) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: '${refused.Text}' cannot be used in a filter or sort on entity '${target.Name}'`));
        }
    }

    /**
     * Whether an identifier token may name `column`: by {@link IdentifierMatches}, or when both are
     * equal after {@link foldIdentifier}.
     */
    private static namesColumn(token: string, column: string): boolean {
        const name = ClientClauseScreen.StripIdentifierQuotes(token);
        return IdentifierMatches(name, column) || ClientClauseScreen.foldIdentifier(name) === ClientClauseScreen.foldIdentifier(column);
    }

    /**
     * An identifier reduced to the form a database collation may compare it in: Unicode
     * compatibility decomposition, combining marks and control, format and default-ignorable
     * characters removed, case folded through upper case, and surrounding spaces trimmed. The same
     * folding as `FoldIdentifier` in `@memberjunction/core` on later lines.
     */
    private static foldIdentifier(name: string): string {
        return name.normalize('NFKD').replace(/[\p{M}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '').toLowerCase().toUpperCase().toLowerCase().trim();
    }

    /**
     * True for `U&` written directly before a quoted name or string (`U&"..."`, `U&'...'`), a
     * form whose text the lexer does not decode. A clause on `MJ: Record Changes` may not use it.
     */
    private static isUnicodeEscapePrefix(token: SQLLexToken, next: SQLLexToken | undefined): boolean {
        return token.Kind === 'word' && token.Text.toLowerCase() === 'u' && next?.Kind === 'operator' && next.Text.startsWith('&') && next.Start === token.End;
    }

    /**
     * Refuses an entity whose read `user` holds under a row filter (role row-level security). SQL
     * that reads the entity's base view directly, such as a subquery in a client clause or an ad-hoc
     * query, does not apply it; RunView on that entity does. An entity whose row-level access a
     * server RunView hook enforces ({@link IsPostRunViewProtectedEntity}) is refused for every user.
     * `MJ: Record Changes` is read with RunView by every caller except the system user. For any other
     * entity, a granted read covers every row and field of its base view.
     *
     * lts/5: row-level security is the only read narrowing on this line (no field-level security and
     * no API-key row filters), so GetUserRowLevelSecurityWhereClause is the full read filter.
     */
    public static AssertUnscopedRead(entity: EntityInfo, user: UserInfo, label: string): void {
        if (IsPostRunViewProtectedEntity(entity.Name)) {
            throw MarkClientSafeRefusal(new Error(
                `Invalid ${label}: entity '${entity.Name}' enforces row-level access in server RunView hooks — SQL that reads its base view directly cannot apply them; read that entity with RunView`,
            ));
        }
        if (IsRecordChangesEntity(entity) && !ClientClauseScreen.IsSystemUser(user)) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: entity '${entity.Name}' must be read with RunView`));
        }
        if (entity.GetUserRowLevelSecurityWhereClause(user, EntityPermissionType.Read, '').length > 0) {
            throw MarkClientSafeRefusal(new Error(
                `Invalid ${label}: entity '${entity.Name}' is row-level-security filtered for you — SQL that reads its base view directly cannot apply that filter; read that entity with RunView`,
            ));
        }
    }

    /**
     * Every FROM item in a parsed statement, and the number of SELECT nodes. The walk visits every
     * property of every node, so it finds a FROM list wherever the grammar puts one: a subquery in a
     * CASE branch, HAVING, a window's ORDER BY or PARTITION BY, a function argument, IN, EXISTS, a
     * set operation or a CTE body. Every FROM item is kept, even when its alias repeats. Names the
     * fallback parse renamed are read back through {@link SQLParser.IdentifierAliases}, which holds
     * only names the parser put in the tree. `skip` is a FROM item node to leave out (the screen's
     * parse wrapper).
     *
     * Each FROM item records whether it reads a CTE in scope there
     * ({@link StatementRelation.IsCTEReference}). A WITH covers its own SELECT, everything below it,
     * and the following set-operation branches unless its SELECT is a parenthesized branch. A CTE
     * body sees the CTEs before it, itself on SQL Server, and every CTE of a PostgreSQL WITH
     * RECURSIVE list. Names match by the dialect's identifier rules ({@link cteNameRules}). The walk
     * keeps a count of the CTEs of each name in scope as it goes, so its time is linear in the tree.
     */
    public static CollectStatementReads(parser: SQLParser, skip?: object): StatementReads {
        const aliases = parser.IdentifierAliases;
        const walk: StatementWalk = {
            Reads: { Relations: [], SelectCount: 0 },
            Visited: new WeakSet<object>(),
            Aliases: aliases,
            Names: ClientClauseScreen.cteNameRules(parser, aliases),
            Skip: skip,
            InScope: new Map<string, number>(),
        };
        ClientClauseScreen.visitNode(walk, parser.AST);
        return walk.Reads;
    }

    /**
     * Refuses SQL whose SELECT keywords, outside literals, quoted identifiers and comments, differ
     * in number from the SELECT nodes a walk of its parse tree found. A subquery the walk cannot
     * see would otherwise go unchecked, so a mismatch fails closed.
     */
    public static AssertEverySelectAccountedFor(sql: string, dialect: SQLParserDialect, reads: StatementReads, label: string): void {
        const keywords = SignificantTokens(LexSQL(sql, dialect)).filter((token) => IsKeyword(token, 'SELECT')).length;
        if (keywords !== reads.SelectCount) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: could not account for every subquery in it — refusing under uncertainty`));
        }
    }

    /**
     * The entity one FROM item reads, or null for an unqualified built-in table function that
     * reads only its arguments. Throws for any other function or row source, and when
     * {@link AssertTableRefReadable} refuses a table name.
     */
    public static AssertRelationReadable(
        allowed: EntityBaseViewAllowList,
        relation: StatementRelation,
        label: string,
        user?: UserInfo,
    ): EntityInfo | null {
        if (relation.TableName) {
            return ClientClauseScreen.AssertTableRefReadable(allowed, relation.SchemaName, relation.TableName, label, user);
        }
        const name = relation.FunctionName;
        if (name && !relation.SchemaName && ClientClauseScreen.ARGUMENT_ONLY_TABLE_FUNCTIONS.has(name.toLowerCase())) {
            return null;
        }
        const source = name ? `the table function '${[relation.SchemaName, name].filter(Boolean).join('.')}'` : 'a row source it cannot identify';
        throw MarkClientSafeRefusal(new Error(`Invalid ${label}: a subquery may read only entity base views, not ${source}`));
    }

    /**
     * The full screen for a whole caller-written statement (ad-hoc SQL), run on the SQL as it will
     * execute: one read statement, no write or DDL at any depth, no name reserved for the parser,
     * every SELECT accounted for, and every FROM item that is not a CTE in scope an entity base view
     * `user` can read unscoped ({@link AssertUnscopedRead}). Base tables, system catalogs and table
     * functions are refused. Throws on the first refusal.
     */
    public static AssertStatementReadsUnscopedEntityViews(
        sql: string,
        entities: readonly EntityInfo[],
        dialect: SQLParserDialect,
        user: UserInfo,
        label: string,
    ): void {
        ClientClauseScreen.AssertNoIdentifierAliasNames(sql, dialect, label);
        const parser = new SQLParser(sql, dialect);
        if (!parser.IsValid || parser.HasWriteStatement || parser.StatementKind !== 'select') {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: not a safe read-only statement — refusing under uncertainty`));
        }
        if (ClientClauseScreen.AstContainsWriteNode(parser.AST)) {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: write/DDL nested in a subquery is not permitted`));
        }
        const reads = ClientClauseScreen.CollectStatementReads(parser);
        ClientClauseScreen.AssertEverySelectAccountedFor(sql, dialect, reads, label);
        const allowed = ClientClauseScreen.BuildEntityBaseViewAllowList(entities);
        for (const relation of reads.Relations) {
            if (relation.IsCTEReference) continue;
            const entity = ClientClauseScreen.AssertRelationReadable(allowed, relation, label, user);
            if (entity) ClientClauseScreen.AssertUnscopedRead(entity, user, label);
        }
    }

    /** Visits one node of the parse tree. */
    private static visitNode(walk: StatementWalk, node: unknown): void {
        if (!node || typeof node !== 'object' || walk.Visited.has(node)) return;
        walk.Visited.add(node);
        if (Array.isArray(node)) {
            node.forEach((child) => ClientClauseScreen.visitNode(walk, child));
            return;
        }
        const record = node as Record<string, unknown>;
        if (record.type === 'select') {
            ClientClauseScreen.visitSelect(walk, record);
            return;
        }
        Object.values(record).forEach((child) => ClientClauseScreen.visitNode(walk, child));
    }

    /**
     * Visits a SELECT node: counts it, adds its FROM items, and visits its CTE bodies and every
     * other property with the CTE names each one can see. The CTEs of its WITH are in scope from
     * their place in the list until the walk leaves the SELECT.
     */
    private static visitSelect(walk: StatementWalk, select: Record<string, unknown>): void {
        walk.Reads.SelectCount++;
        const ctes: unknown[] = Array.isArray(select.with) ? select.with : [];
        const declared = ctes.map((cte) => walk.Names.DeclaredName(ClientClauseScreen.cteNameNode(cte)));
        ClientClauseScreen.enterScope(walk, declared);
        ClientClauseScreen.addFromItems(walk, select.from);
        ClientClauseScreen.leaveScope(walk, declared);
        ClientClauseScreen.visitCTEBodies(walk, ctes, declared);
        const ownBranchOnly = ctes.length > 0 && select.parentheses_symbol === true;
        for (const [key, child] of Object.entries(select)) {
            if (key === 'with') continue;
            const outsideWith = key === '_next' && ownBranchOnly;
            if (outsideWith) ClientClauseScreen.leaveScope(walk, declared);
            ClientClauseScreen.visitNode(walk, child);
            if (outsideWith) ClientClauseScreen.enterScope(walk, declared);
        }
        ClientClauseScreen.leaveScope(walk, declared);
    }

    /**
     * Visits the bodies of one WITH list, whose CTE names are `declared`. Body `i` sees the CTEs
     * before it, itself too on SQL Server, and every CTE of a RECURSIVE list. Each CTE comes into
     * scope once, at its place in the list, and all of them are in scope afterwards.
     */
    private static visitCTEBodies(walk: StatementWalk, ctes: readonly unknown[], declared: readonly (string | null)[]): void {
        const recursive = ctes.some((cte) => ClientClauseScreen.isRecursiveCTE(cte));
        let entered = 0;
        ctes.forEach((cte, i) => {
            const visible = recursive ? ctes.length : walk.Names.BodySeesItself ? i + 1 : i;
            for (; entered < visible; entered++) ClientClauseScreen.countName(walk, declared[entered], 1);
            ClientClauseScreen.visitNode(walk, cte);
        });
        for (; entered < ctes.length; entered++) ClientClauseScreen.countName(walk, declared[entered], 1);
    }

    /** Adds the relation each FROM item names, marking an unqualified reference to a CTE in scope. */
    private static addFromItems(walk: StatementWalk, from: unknown): void {
        const items: unknown[] = Array.isArray(from) ? from : from ? [from] : [];
        for (const item of items) {
            if (!item || typeof item !== 'object' || item === walk.Skip) continue;
            const relation = ClientClauseScreen.relationOf(item as Record<string, unknown>, walk.Aliases);
            if (!relation) continue;
            const name = relation.TableName && !relation.SchemaName ? walk.Names.ReferenceName(relation.TableName) : null;
            relation.IsCTEReference = name !== null && (walk.InScope.get(name) ?? 0) > 0;
            walk.Reads.Relations.push(relation);
        }
    }

    /** Brings each readable name among `names` into scope once more. */
    private static enterScope(walk: StatementWalk, names: readonly (string | null)[]): void {
        for (const name of names) ClientClauseScreen.countName(walk, name, 1);
    }

    /** Takes each readable name among `names` out of scope once. */
    private static leaveScope(walk: StatementWalk, names: readonly (string | null)[]): void {
        for (const name of names) ClientClauseScreen.countName(walk, name, -1);
    }

    /**
     * Adds `delta` to the in-scope count of `name` when it is readable. A count that drops to zero
     * stays in the map: in V8, each delete of a key leaves an entry that later lookups of that key
     * step over until the map is rebuilt.
     */
    private static countName(walk: StatementWalk, name: string | null, delta: 1 | -1): void {
        if (name) walk.InScope.set(name, (walk.InScope.get(name) ?? 0) + delta);
    }

    /** The name node of one item of a `with` list. */
    private static cteNameNode(cte: unknown): unknown {
        return cte && typeof cte === 'object' ? (cte as { name?: unknown }).name : undefined;
    }

    /** True for the item of a `with` list that carries RECURSIVE (the parser marks the first). */
    private static isRecursiveCTE(cte: unknown): boolean {
        return !!cte && typeof cte === 'object' && (cte as { recursive?: unknown }).recursive === true;
    }

    /**
     * How the parser's dialect matches a FROM item to a CTE. SQL Server ignores case, and a CTE
     * body reads its own CTE. PostgreSQL folds an unquoted name to lower case and matches a quoted
     * one exactly ({@link postgresNameRules}). A dialect that quotes identifiers any other way
     * matches no CTE.
     */
    private static cteNameRules(parser: SQLParser, aliases: ReadonlyMap<string, string> | null): CTENameRules {
        const quote = parser.Dialect.QuoteIdentifier('x');
        if (quote.startsWith('[')) {
            return {
                DeclaredName: (node) => ClientClauseScreen.asciiLower(ClientClauseScreen.identifierText(node, aliases)) || null,
                ReferenceName: (text) => ClientClauseScreen.asciiLower(text) || null,
                BodySeesItself: true,
            };
        }
        if (quote.startsWith('"')) return ClientClauseScreen.postgresNameRules(parser, aliases);
        return { DeclaredName: () => null, ReferenceName: () => null, BodySeesItself: false };
    }

    /**
     * PostgreSQL's CTE name rules. A CTE name node says whether it was quoted. A FROM item's name
     * does not, so its quoting comes from the SQL's tokens: a name with upper-case letters that the
     * SQL writes only quoted is exact, one it writes only unquoted folds to lower case, and one it
     * writes both ways, or not as a token at all, matches no CTE.
     */
    private static postgresNameRules(parser: SQLParser, aliases: ReadonlyMap<string, string> | null): CTENameRules {
        const quoted = new Set<string>();
        const bare = new Set<string>();
        for (const token of LexSQL(parser.SQL, parser.Dialect)) {
            if (token.Kind === 'word') bare.add(token.Text);
            else if (token.Kind === 'identifier' && token.Text.startsWith('"')) quoted.add(token.Text.slice(1, -1).split('""').join('"'));
        }
        const referenceName = (text: string): string | null => {
            const folded = ClientClauseScreen.asciiLower(text);
            if (folded === text) return text || null;
            if (quoted.has(text) && !bare.has(text)) return text;
            if (bare.has(text) && !quoted.has(text)) return folded;
            return null;
        };
        const declaredName = (node: unknown): string | null => {
            const name = node && typeof node === 'object' ? (node as { type?: unknown; value?: unknown }) : null;
            if (typeof name?.value === 'string' && name.type === 'double_quote_string') return name.value || null;
            if (typeof name?.value === 'string' && name.type === 'default') return ClientClauseScreen.asciiLower(name.value) || null;
            return referenceName(ClientClauseScreen.identifierText(node, aliases));
        };
        return { DeclaredName: declaredName, ReferenceName: referenceName, BodySeesItself: false };
    }

    /** `text` with ASCII upper-case letters in lower case: PostgreSQL's folding of an unquoted name. */
    private static asciiLower(text: string): string {
        return text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
    }

    /**
     * The relation one FROM item names. A derived table and a VALUES list name none; the walk
     * reaches any subquery inside them.
     */
    private static relationOf(item: Record<string, unknown>, aliases: ReadonlyMap<string, string> | null): StatementRelation | null {
        const table = ClientClauseScreen.identifierText(item.table, aliases);
        if (table) {
            const database = ClientClauseScreen.identifierText(item.db, aliases);
            const schema = ClientClauseScreen.identifierText(item.schema, aliases);
            return { SchemaName: schema ? `${database}.${schema}` : database, TableName: table, FunctionName: '', IsCTEReference: false };
        }
        const expr = item.expr && typeof item.expr === 'object' ? (item.expr as { type?: unknown; ast?: unknown; name?: unknown }) : null;
        if (expr?.ast || expr?.type === 'values') return null;
        if (expr?.type === 'function') return ClientClauseScreen.functionRelation(expr.name, aliases);
        return { SchemaName: '', TableName: '', FunctionName: '', IsCTEReference: false };
    }

    /** The relation a table function names. Leading name parts join the schema, so a qualified name never matches a built-in. */
    private static functionRelation(name: unknown, aliases: ReadonlyMap<string, string> | null): StatementRelation {
        if (typeof name === 'string') return { SchemaName: '', TableName: '', FunctionName: name, IsCTEReference: false };
        const record = name && typeof name === 'object' ? (name as { name?: unknown; schema?: unknown }) : {};
        const parts = Array.isArray(record.name) ? record.name.map((part) => ClientClauseScreen.identifierText(part, aliases)) : [];
        const qualifiers = [ClientClauseScreen.identifierText(record.schema, aliases), ...parts.slice(0, -1)].filter(Boolean);
        return { SchemaName: qualifiers.join('.'), TableName: '', FunctionName: parts[parts.length - 1] ?? '', IsCTEReference: false };
    }

    /**
     * The text of an identifier node (a string, or the PostgreSQL grammar's `{ value }` node), with
     * a name the fallback parse renamed read back from `aliases`; empty when unreadable.
     */
    private static identifierText(value: unknown, aliases: ReadonlyMap<string, string> | null): string {
        let text = '';
        if (typeof value === 'string') {
            text = value;
        } else if (value && typeof value === 'object') {
            const node = value as { value?: unknown; expr?: unknown };
            if (typeof node.value === 'string') text = node.value;
            else if (node.expr) return ClientClauseScreen.identifierText(node.expr, aliases);
        }
        return ClientClauseScreen.StripIdentifierQuotes(aliases?.get(text) ?? text);
    }

    /** The FROM item of the screen's parse wrapper: the root statement's only FROM item, when it is `__mj_clause_screen`. */
    private static wrapperFromItem(ast: unknown): object | undefined {
        const root = Array.isArray(ast) ? ast[0] : ast;
        const from = root && typeof root === 'object' ? (root as Record<string, unknown>).from : undefined;
        if (!Array.isArray(from) || from.length !== 1 || !from[0] || typeof from[0] !== 'object') return undefined;
        const item = from[0] as Record<string, unknown>;
        const isWrapper =
            ClientClauseScreen.identifierText(item.table, null).toLowerCase() === '__mj_clause_screen' &&
            !ClientClauseScreen.identifierText(item.db, null) &&
            !ClientClauseScreen.identifierText(item.schema, null);
        return isWrapper ? item : undefined;
    }

    /** The text variants of one clause; a platform-specific clause yields each of its variants. */
    private static clauseVariants(value: ClientClauseText, label: string, dialect: SQLParserDialect): ClauseVariant[] {
        if (value == null) return [];
        if (typeof value === 'string') return [{ Text: value, Dialect: dialect }];
        if (!IsPlatformSQL(value) || typeof value.default !== 'string') {
            throw MarkClientSafeRefusal(new Error(`Invalid ${label}: expected SQL text`));
        }
        const variants: ClauseVariant[] = [{ Text: value.default, Dialect: dialect }];
        for (const [variant, variantDialect] of [[value.sqlserver, new SQLServerDialect()], [value.postgresql, new PostgreSQLDialect()]] as const) {
            if (variant == null) continue;
            if (typeof variant !== 'string') throw MarkClientSafeRefusal(new Error(`Invalid ${label}: expected SQL text`));
            variants.push({ Text: variant, Dialect: variantDialect });
        }
        return variants;
    }

    /**
     * The clause with T-SQL bracket identifiers in the dialect's own quoting, for a dialect that
     * does not quote with brackets. The PostgreSQL provider accepts `[Name]` in a client clause and
     * converts it the same way before running it (`PostgreSQLDataProvider.quoteIdentifiersInSQL`).
     * Only a bracket around a plain name changes; any other bracket stays as written, and the
     * grammar refuses it.
     */
    private static toDialectQuoting(clause: string, dialect: SQLParserDialect): string {
        if (dialect.QuoteIdentifier('x').startsWith('[')) return clause;
        return clause.replace(/\[(\w[\w\s]*)\]/g, (_bracketed: string, name: string) => dialect.QuoteIdentifier(name));
    }
}
