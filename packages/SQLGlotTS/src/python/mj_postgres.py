"""
MemberJunction PostgreSQL dialect for sqlglot.

Encodes MJ's SQL-Server→PostgreSQL conventions in the sqlglot AST (custom
Generator + AST transform passes) rather than in output-text regex. This is the
"Category B" (regular DDL/DML) transpiler for the split-and-regenerate pipeline;
procedural SQL, CodeGen objects, and mj-sync metadata are handled out of band
(regenerated / re-seeded / hand-authored), so this dialect only has to be strong
on the regular-DDL surface — which is sqlglot's sweet spot.

What is encoded in the AST:
  * Type mapping: BIT→BOOLEAN, UNIQUEIDENTIFIER→UUID, NVARCHAR/VARCHAR(MAX)→TEXT,
    DATETIME/DATETIME2/SMALLDATETIME→TIMESTAMPTZ, MONEY→DECIMAL(19,4).
  * Function rewrites: NEWID/NEWSEQUENTIALID→gen_random_uuid(), GETDATE/GETUTCDATE→now().
  * Boolean column defaults: BIT DEFAULT 1/0 → BOOLEAN DEFAULT TRUE/FALSE.
  * Identifier quoting (PascalCase identifiers preserved via double-quotes).

The non-SQL templating macros ``${flyway:defaultSchema}`` (an app's own schema)
and ``${mjSchema}`` (MJ core's schema in Open App migrations) are protected to
sentinel identifiers before parsing and restored verbatim by the Generator
(``identifier_sql`` / ``literal_sql``) — an AST-level restore, not an output-text
rewrite. They are templating macros, not SQL, so they cannot live inside the SQL
grammar itself.

Reference for the SS→PG type overrides: SQLConverter ``TypeResolver.MJ_OVERRIDES``.
"""
from __future__ import annotations

import bisect as _bisect
import json as _json
import os as _os
import re as _re
import sqlglot
from sqlglot import exp
from sqlglot.dialects.postgres import Postgres
from sqlglot.dialects.tsql import TSQL

# sqlglot's node type for a T-SQL `IF …` statement varies across versions — `exp.If` in
# older releases, `exp.IfBlock` only from 29.0.0. The committed pin (requirements.txt,
# sqlglot~=27.18.0) has NO IfBlock, so a bare `exp.IfBlock` attribute access would raise
# AttributeError on every statement reaching the plain-SQL path. Resolve whichever names
# exist ONCE at import, so the isinstance guard is version-tolerant (issue #3252 review).
_IF_NODE_TYPES = tuple(t for t in (getattr(exp, "If", None), getattr(exp, "IfBlock", None)) if t is not None)
_SHA2_NODE_TYPES = tuple(t for t in (getattr(exp, "SHA2", None), getattr(exp, "SHA2Digest", None)) if t is not None)
_EXECUTE_NODE_TYPES = tuple(t for t in (getattr(exp, "Execute", None),) if t is not None)

# The Flyway / Open App schema templating macros are not SQL; protect them to
# word-character sentinel identifiers for the parse, then restore them verbatim.
FLYWAY_MACRO = "${flyway:defaultSchema}"
FLYWAY_SENTINEL = "__mj_flyway_default_schema__"
MJ_SCHEMA_MACRO = "${mjSchema}"
MJ_SCHEMA_SENTINEL = "__mj_flyway_mjschema__"

_MACRO_PAIRS: tuple[tuple[str, str], ...] = (
    (FLYWAY_MACRO, FLYWAY_SENTINEL),
    (MJ_SCHEMA_MACRO, MJ_SCHEMA_SENTINEL),
)
_WORD_SUFFIX = _re.compile(r"^[A-Za-z0-9_]+$")


def _protect_schema_macros(s: str) -> str:
    """Replace non-SQL schema templating macros with valid SQL word sentinels before parsing."""
    for macro, sentinel in _MACRO_PAIRS:
        s = s.replace(macro, sentinel)
    return s


def _restore_schema_macros(s: str) -> str:
    """Restore schema templating macros from their internal sentinels."""
    for macro, sentinel in _MACRO_PAIRS:
        s = s.replace(sentinel, macro)
    return s


def _gap_snippet(s: str, limit: int = 80) -> str:
    """Restore schema sentinels BEFORE truncating a gap/drop snippet so an 80-char cut
    never slices mid-sentinel and leaks a `__mj_flyway_...` fragment into output comments."""
    return _restore_schema_macros(s)[:limit]


def _is_exact_macro(name: str) -> bool:
    """True when `name` is an exact schema macro or sentinel (never composed with a suffix)."""
    return any(name == macro or name == sentinel for macro, sentinel in _MACRO_PAIRS)


def _is_schema_qualifier(ident: exp.Identifier) -> bool:
    """True when `ident` names a schema rather than a table or column: the `db`/`catalog` slot
    of a Table or Column, the schema prefix of a `schema.fn(...)` call, or the target of
    `CREATE/DROP/GRANT/REVOKE … SCHEMA`."""
    parent = ident.parent
    if isinstance(parent, (exp.Table, exp.Column)) and ident.arg_key in ("db", "catalog"):
        return True
    if isinstance(parent, exp.Dot) and ident.arg_key == "this" and isinstance(parent.expression, exp.Func):
        return True
    if isinstance(parent, exp.Table) and ident.arg_key == "this":
        stmt = parent.parent
        while isinstance(stmt, exp.Schema):
            stmt = stmt.parent
        return (
            isinstance(stmt, (exp.Create, exp.Drop, exp.Grant, exp.Revoke))
            and (stmt.args.get("kind") or "").upper() == "SCHEMA"
        )
    return False


def _macro_ident(name: str) -> str | None:
    """Return the restored macro identifier when `name` is one of MJ's schema macros/sentinels
    (exact or composed with an ASCII word suffix, e.g. `${mjSchema}_BizAppsCommon`), else None.

    Callers unquote exact macros unconditionally and unquote composed names only in schema-qualifier
    positions so composed column/table names (e.g. `"${flyway:defaultSchema}_CreatedAt"`) stay quoted.
    """
    for macro, sentinel in _MACRO_PAIRS:
        if name == sentinel or name == macro:
            return macro
        if name.startswith(sentinel):
            suffix = name[len(sentinel):]
            if suffix and _WORD_SUFFIX.match(suffix):
                return macro + suffix
        if name.startswith(macro):
            suffix = name[len(macro):]
            if suffix and _WORD_SUFFIX.match(suffix):
                return name
    return None


# The stock PostgreSQL DATEDIFF generator, kept for units other than day.
_PG_DATEDIFF_SQL = Postgres.Generator.TRANSFORMS[exp.DateDiff]


_PG_RESERVED_SCHEMA_KEYWORDS = frozenset({
    "all", "analyse", "analyze", "and", "any", "array", "as", "asc", "asymmetric",
    "both", "case", "cast", "check", "collate", "column", "constraint", "create",
    "current_catalog", "current_date", "current_role", "current_time", "current_timestamp",
    "current_user", "default", "deferrable", "desc", "distinct", "do", "else", "end",
    "except", "false", "fetch", "for", "foreign", "from", "grant", "group", "having",
    "in", "initially", "intersect", "into", "lateral", "leading", "limit", "localtime",
    "localtimestamp", "not", "null", "offset", "on", "only", "or", "order", "placing",
    "primary", "references", "returning", "select", "session_user", "some", "symmetric",
    "system_user", "table", "then", "to", "trailing", "true", "union", "unique", "user",
    "using", "variadic", "when", "where", "window", "with",
})
_SIMPLE_SCHEMA_IDENT_RE = _re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_MACRO_ONLY_SCHEMA_RE = _re.compile(r"^\$\{[A-Za-z0-9_.:-]+\}$")
_RUNTIME_CREATED_SCHEMAS = frozenset({"__mj_udt"})


def _quote_pg_schema_ident(schema: str) -> str:
    """Mirror of SQLConverter's `QuotePgSchemaIdent`: unquoted for simple non-reserved ASCII
    identifiers (and Flyway macros); double-quoted for reserved keywords, hyphenated/special names,
    and runtime-created case-sensitive schemas (`__mj_UDT`)."""
    if _MACRO_ONLY_SCHEMA_RE.match(schema):
        return schema
    low = schema.lower()
    if (
        _SIMPLE_SCHEMA_IDENT_RE.match(schema)
        and low not in _PG_RESERVED_SCHEMA_KEYWORDS
        and low not in _RUNTIME_CREATED_SCHEMAS
    ):
        return schema
    return '"' + schema.replace('"', '""') + '"'


class MJPostgres(Postgres):
    """PostgreSQL generation with MJ's type/function/boolean conventions baked in."""

    class Generator(Postgres.Generator):
        TRANSFORMS = {
            **Postgres.Generator.TRANSFORMS,
            # SS JSON_VALUE(col,'$.path') → JSONExtractScalar. PG's default
            # JSON_EXTRACT_PATH_TEXT needs a json arg, but MJ stores JSON in text
            # columns; cast to jsonb and use ->> (single key) / #>> (nested).
            exp.JSONExtractScalar: lambda self, e: _json_extract_scalar_sql(self, e),
            # SS DATEDIFF(day, s, e) counts date boundaries crossed; the stock PG form is epoch
            # arithmetic over timestamps (fractional days truncated), which disagrees with SS
            # across midnight. Subtracting dates matches SS and the legacy converter (#6348).
            exp.DateDiff: lambda self, e: _datediff_sql(self, e),
            # SS HASHBYTES('SHA2_256'|'SHA2_512', x) parses to SHA2 (27.x) or SHA2Digest (30.x).
            # PG's sha256/sha512 take bytea, so the text argument is encoded first (#6538 item 3).
            **{t: (lambda self, e: _sha2_sql(self, e)) for t in _SHA2_NODE_TYPES},
            # SS HASHBYTES('MD5', x) parses to MD5 and returns bytes; PG md5() returns hex text.
            exp.MD5: lambda self, e: _md5_sql(self, e),
        }
        TYPE_MAPPING = {
            **Postgres.Generator.TYPE_MAPPING,
            exp.DataType.Type.BIT: "BOOLEAN",
            # SS date/time types are tz-aware in MJ (oracle stores them as
            # `timestamp with time zone`); sqlglot otherwise defaults to plain TIMESTAMP.
            exp.DataType.Type.DATETIME: "TIMESTAMPTZ",
            exp.DataType.Type.DATETIME2: "TIMESTAMPTZ",
            exp.DataType.Type.SMALLDATETIME: "TIMESTAMPTZ",
            # SS currency types: PG's MONEY is locale-dependent and SMALLMONEY isn't a
            # PG type at all; match codegen's regenerated schema (DECIMAL with SS scale).
            exp.DataType.Type.MONEY: "DECIMAL(19, 4)",
            exp.DataType.Type.SMALLMONEY: "DECIMAL(10, 4)",
            # SS TINYINT is unsigned (0..255), so the T-SQL reader parses it as UTINYINT, which
            # the stock Postgres generator emits verbatim — not a PostgreSQL type. SMALLINT is
            # the smallest PG integer that holds the full 0..255 range.
            exp.DataType.Type.UTINYINT: "SMALLINT",
            exp.DataType.Type.TINYINT: "SMALLINT",
        }

        def identifier_sql(self, expression: exp.Identifier) -> str:
            # Exact schema macros are always schemas and emit unquoted; composed macro-prefixed
            # identifiers emit unquoted only in schema-qualifier position (leaving composed
            # column/table names like `"${flyway:defaultSchema}_CreatedAt"` double-quoted).
            name = expression.name
            restored = _macro_ident(name)
            if restored is not None and (_is_exact_macro(name) or _is_schema_qualifier(expression)):
                return restored
            # H9: When an explicit target/core schema is active (`--schema AppData` / `--core-schema`),
            # emit schema qualifiers matching that active schema using the exact same quoting/folding
            # policy as `QuotePgSchemaIdent`, so DDL (`AppData."Item"`) and DML (`[AppData].Item`)
            # always resolve to the same physical PostgreSQL schema.
            if _is_schema_qualifier(expression) and name:
                low = name.lower()
                if _DEFAULT_SCHEMA and low == _DEFAULT_SCHEMA:
                    return _quote_pg_schema_ident(_DEFAULT_SCHEMA_RAW)
                if _CORE_SCHEMA and low == _CORE_SCHEMA:
                    return _quote_pg_schema_ident(_CORE_SCHEMA_RAW)
            return super().identifier_sql(expression)

        def grantprincipal_sql(self, expression: exp.GrantPrincipal) -> str:
            # PostgreSQL treats PUBLIC as an unquoted pseudo-role keyword, never `"PUBLIC"`.
            if (
                isinstance(expression.this, exp.Identifier)
                and expression.this.name.upper() == "PUBLIC"
                and not expression.args.get("kind")
            ):
                return "PUBLIC"
            return super().grantprincipal_sql(expression)

        def _grant_or_revoke_sql(
            self,
            expression: exp.Grant | exp.Revoke,
            keyword: str,
            preposition: str,
            grant_option_prefix: str = "",
            grant_option_suffix: str = "",
        ) -> str:
            # NOTE for sqlglot upgrades: overrides sqlglot's private Generator._grant_or_revoke_sql
            # helper (not part of sqlglot's public API). Re-verify signature and call sites on upgrades.
            # T-SQL omits the object kind on `GRANT/REVOKE EXECUTE ON [schema].[spName]`,
            # whereas PostgreSQL requires `ON ROUTINE` (covers both FUNCTION and PROCEDURE).
            if not expression.args.get("kind"):
                privs = expression.args.get("privileges") or []
                is_execute = any(
                    isinstance(p, exp.GrantPrivilege)
                    and p.name.upper() in ("EXECUTE", "EXEC")
                    for p in privs
                )
                if is_execute:
                    patched = expression.copy()
                    patched.set("kind", "ROUTINE")
                    return super()._grant_or_revoke_sql(
                        patched,
                        keyword=keyword,
                        preposition=preposition,
                        grant_option_prefix=grant_option_prefix,
                        grant_option_suffix=grant_option_suffix,
                    )
            return super()._grant_or_revoke_sql(
                expression,
                keyword=keyword,
                preposition=preposition,
                grant_option_prefix=grant_option_prefix,
                grant_option_suffix=grant_option_suffix,
            )

        def literal_sql(self, expression: exp.Literal) -> str:
            # The macro is protected to the sentinel by a blanket text replace before the
            # parse, so it also gets baked into the *content* of string literals — e.g. the
            # Entity.SchemaName seed value `'${flyway:defaultSchema}'`, or a schema qualifier
            # embedded in a stored RowLevelSecurityFilter predicate. `identifier_sql` only
            # restores the macro in identifier position; string-literal content never passes
            # through it, so restore the sentinel here too (substring, since it may be a
            # qualifier inside a larger predicate string). AST-level, not an output rewrite.
            if expression.is_string and expression.this and any(
                sentinel in expression.this for _, sentinel in _MACRO_PAIRS
            ):
                restored = _restore_schema_macros(expression.this)
                return f"{self.dialect.QUOTE_START}{self.escape_str(restored)}{self.dialect.QUOTE_END}"
            return super().literal_sql(expression)

        def anonymous_sql(self, expression: exp.Anonymous) -> str:
            # A user function keeps its written name. The stock generator upper-cases an
            # unqualified unknown function (`fnBusinessToday()` → `FNBUSINESSTODAY()`), which
            # PostgreSQL folds to `fnbusinesstoday` and cannot find. A mixed-case name is emitted
            # quoted, the way CodeGen creates it (#6348).
            name = expression.name or ""
            if name and name != name.upper() and name != name.lower():
                quoted = self.sql(exp.to_identifier(name, quoted=True))
                return f"{quoted}({self.format_args(*expression.expressions)})"
            return super().anonymous_sql(expression)

        def indexparameters_sql(self, expression: exp.IndexParameters) -> str:
            # A SQL Server unique index treats NULLs as equal; PostgreSQL's default does not, so a
            # converted unique index would accept duplicates the source refuses. Every converted
            # unique index keeps SQL Server semantics with NULLS NOT DISTINCT (PG 15+, #5194).
            sql = super().indexparameters_sql(expression)
            if not _is_unique_index_params(expression):
                return sql
            columns = self.expressions(expression, key="columns", flat=True)
            include = self.expressions(expression, key="include", flat=True)
            anchor = f"({columns})" + (f" INCLUDE ({include})" if include else "")
            pos = sql.find(anchor)
            if pos < 0:
                return sql
            end = pos + len(anchor)
            return f"{sql[:end]} NULLS NOT DISTINCT{sql[end:]}"

        def datatype_sql(self, expression: exp.DataType) -> str:
            has_max = any(
                isinstance(e, exp.DataTypeParam) and isinstance(e.this, exp.Var) and e.name.upper() == "MAX"
                for e in expression.expressions
            )
            # SS NVARCHAR(MAX)/VARCHAR(MAX) → PG TEXT (PG has no MAX length sentinel).
            if has_max and expression.this in (exp.DataType.Type.VARCHAR, exp.DataType.Type.NVARCHAR, exp.DataType.Type.CHAR):
                return "TEXT"
            # SS VARBINARY/BINARY(MAX|n) → PG BYTEA (takes no length modifier).
            if expression.this in (exp.DataType.Type.VARBINARY, exp.DataType.Type.BINARY):
                return "BYTEA"
            # SS FLOAT[(n)]: n<=24 is 4-byte (REAL), n>24 or bare is 8-byte (DOUBLE
            # PRECISION). sqlglot maps bare FLOAT→REAL, narrowing to 4-byte; correct it.
            if expression.this in (exp.DataType.Type.FLOAT, exp.DataType.Type.DOUBLE):
                params = [e for e in expression.expressions if isinstance(e, exp.DataTypeParam)]
                precision = None
                if params and isinstance(params[0].this, exp.Literal) and not params[0].this.is_string:
                    precision = int(params[0].name)
                return "REAL" if (precision is not None and precision <= 24) else "DOUBLE PRECISION"
            # Precision clamping for DATETIME2/DATETIMEOFFSET/TIMESTAMP/TIMESTAMPTZ (#7675):
            # PostgreSQL caps fractional seconds at 6 (T-SQL allows 7, which fails on PG).
            # Inside CAST/TRY_CAST/CONVERT, DATETIME2 has no timezone semantics so it maps to
            # TIMESTAMP[(min(n, 6))]; in DDL column definitions, DATETIME2 preserves MJ's
            # TIMESTAMPTZ convention while clamping precision > 6.
            if expression.this in (
                exp.DataType.Type.DATETIME2,
                exp.DataType.Type.TIMESTAMPTZ,
                exp.DataType.Type.TIMESTAMP,
            ):
                params = [e for e in expression.expressions if isinstance(e, exp.DataTypeParam)]
                prec = None
                if params and isinstance(params[0].this, exp.Literal) and not params[0].this.is_string:
                    try:
                        prec = min(int(params[0].name), 6)
                    except ValueError:
                        prec = None
                if expression.this == exp.DataType.Type.DATETIME2:
                    in_cast = isinstance(expression.parent, (exp.Cast, exp.TryCast, exp.Convert))
                    base_type = "TIMESTAMP" if in_cast else "TIMESTAMPTZ"
                    # PostgreSQL's unbounded TIMESTAMP is already 6-digit microsecond precision
                    # (typmod -1). Omitting redundant `(6)` on casts preserves exact microsecond
                    # precision while keeping CREATE OR REPLACE VIEW compatible with existing
                    # `timestamp without time zone` view columns such as vwAIUsageFacts (#7675).
                    if in_cast and (prec is None or prec >= 6):
                        return base_type
                    return f"{base_type}({prec})" if prec is not None else base_type
                if prec is not None:
                    base_type = "TIMESTAMPTZ" if expression.this == exp.DataType.Type.TIMESTAMPTZ else "TIMESTAMP"
                    return f"{base_type}({prec})"
            return super().datatype_sql(expression)

        def lateral_sql(self, expression: exp.Lateral) -> str:
            # sqlglot 30.x appends `ON TRUE` for T-SQL OUTER/CROSS APPLY (cross_apply is not None),
            # while the pinned 27.18.0 omits it, emitting invalid PG `LEFT/INNER JOIN LATERAL (...) AS a`
            # without an ON clause (#7675). Append `ON TRUE` only when absent so 27.18 and 30.x emit
            # identical valid PostgreSQL without duplicating `ON TRUE`.
            sql = super().lateral_sql(expression)
            if expression.args.get("cross_apply") is not None:
                parent = expression.parent
                has_join_cond = isinstance(parent, exp.Join) and bool(
                    parent.args.get("on") or parent.args.get("using")
                )
                if not has_join_cond and not _re.search(r"\bON\s+TRUE\s*$", sql, _re.IGNORECASE):
                    sql = f"{sql} ON TRUE"
            return sql


# Functions whose SS form maps to a PG builtin (name-only rewrite).
_FUNC_REWRITES = {
    "NEWID": "GEN_RANDOM_UUID",
    "NEWSEQUENTIALID": "GEN_RANDOM_UUID",
    "GETDATE": "NOW",
    "GETUTCDATE": "NOW",
    "SYSDATETIME": "NOW",
    "SYSUTCDATETIME": "NOW",
}


# SS principal/session functions → PG CURRENT_USER (emitted bare, no parens).
# (SUSER_NAME/SUSER_SNAME already parse to exp.CurrentUser in sqlglot; USER_NAME
# parses to an Anonymous func and needs the explicit rewrite. These show up in
# column DEFAULTs — left untranslated they fail the whole CREATE TABLE.)
_CURRENT_USER_FUNCS = {"USER_NAME", "SUSER_NAME", "SUSER_SNAME", "CURRENT_USER", "SESSION_USER"}


def _rewrite_functions(node: exp.Expression) -> exp.Expression:
    """Rewrite SS-specific functions to PG equivalents in the AST."""
    if isinstance(node, exp.Anonymous) and node.name:
        upper = node.name.upper()
        if upper in _CURRENT_USER_FUNCS:
            return exp.CurrentUser()
        if upper in _FUNC_REWRITES:
            return exp.func(_FUNC_REWRITES[upper])
    # Some SS funcs parse to typed nodes rather than Anonymous. SYSDATETIMEOFFSET()
    # parses to CurrentTimestampLTZ; GETDATE() to CurrentTimestamp.
    if isinstance(node, (exp.CurrentTimestamp, exp.CurrentTimestampLTZ)):
        return exp.func("NOW")
    return node


def _rewrite_string_concat(node: exp.Expression) -> exp.Expression:
    """T-SQL string concatenation with `+` → PG `||`. Only when an operand is clearly
    a string (literal, N'...', or an already-rewritten `||` chain), so numeric `a + b`
    is left alone. Post-order traversal handles chains (`'a' + b + 'c'`) innermost-first."""
    if isinstance(node, exp.Add):
        def is_strish(x: exp.Expression) -> bool:
            return isinstance(x, (exp.National, exp.DPipe)) or (isinstance(x, exp.Literal) and x.is_string)
        if is_strish(node.left) or is_strish(node.right):
            return exp.DPipe(this=node.left, expression=node.right)
    return node


def _json_extract_scalar_sql(self, expression: exp.JSONExtractScalar) -> str:
    """JSONExtractScalar (from SS JSON_VALUE) → `(col::jsonb) ->> 'key'` (single path)
    or `(col::jsonb) #>> '{a,b}'` (nested). Casting to jsonb lets it work on the text
    columns MJ stores JSON in (PG's JSON_EXTRACT_PATH_TEXT requires a real json arg)."""
    this = self.sql(expression, "this")
    path = expression.expression
    # Skip the `$` root element (empty name) — keep only the key/segment names.
    parts = [p.name for p in path.expressions if p.name] if isinstance(path, exp.JSONPath) else None
    if parts and len(parts) > 1:
        return f"(({this})::jsonb #>> '{{{','.join(parts)}}}')"
    key = parts[0] if parts else (path.name if path else "")
    return f"(({this})::jsonb ->> '{key}')"


def _unwrap_time_str(x: exp.Expression) -> exp.Expression:
    """The T-SQL reader wraps DATEDIFF arguments in TimeStrToTime; the date cast replaces it."""
    return x.this if isinstance(x, exp.TimeStrToTime) else x


def _datediff_sql(self, expression: exp.DateDiff) -> str:
    """`DATEDIFF(day, s, e)` → `(CAST(e AS DATE) - CAST(s AS DATE))`; other units unchanged."""
    unit = (expression.text("unit") or "").upper()
    if unit not in ("DAY", "DD", "D"):
        return _PG_DATEDIFF_SQL(self, expression)
    end = self.sql(_unwrap_time_str(expression.this))
    start = self.sql(_unwrap_time_str(expression.expression))
    return f"(CAST({end} AS DATE) - CAST({start} AS DATE))"


def _unwrap_varbinary_cast(node: exp.Expression | None) -> exp.Expression | None:
    """Unwrap T-SQL `CONVERT(VARBINARY(n), text_expr)` / `CAST(text_expr AS VARBINARY(n))`
    inside HASHBYTES so PG does not pass `BYTEA` into `CONVERT_TO(text, 'UTF8')` or
    `MD5(text)` (#6538 item 3). Supports both sqlglot 27.x (`Cast`) and 30.x (`Convert`)."""
    inner = _unwrap_paren(node) if node is not None else None
    if isinstance(inner, (exp.Cast, exp.TryCast)) and inner.to is not None and inner.to.this in (
        exp.DataType.Type.VARBINARY,
        exp.DataType.Type.BINARY,
    ):
        return inner.this
    convert_type = getattr(exp, "Convert", None)
    if (
        convert_type is not None
        and isinstance(inner, convert_type)
        and isinstance(inner.this, exp.DataType)
        and inner.this.this in (exp.DataType.Type.VARBINARY, exp.DataType.Type.BINARY)
        and inner.expression is not None
    ):
        return inner.expression
    return node


def _sha2_sql(self, expression: exp.SHA2) -> str:
    """SHA2(x, 256|512) → `SHA256|SHA512(CONVERT_TO(x, 'UTF8'))`."""
    length = expression.text("length") or "256"
    fn = "SHA512" if length == "512" else "SHA256"
    arg = _unwrap_varbinary_cast(expression.this)
    return f"{fn}(CONVERT_TO({self.sql(arg)}, 'UTF8'))"


def _md5_sql(self, expression: exp.MD5) -> str:
    """MD5(x) → `DECODE(MD5(x), 'hex')` (unwrapping redundant VARBINARY cast)."""
    arg = _unwrap_varbinary_cast(expression.this)
    return f"DECODE(MD5({self.sql(arg)}), 'hex')"


def _is_unique_index_params(params: exp.IndexParameters) -> bool:
    """True when these index parameters belong to a `CREATE UNIQUE INDEX`."""
    index = params.parent
    if not isinstance(index, exp.Index):
        return False
    if index.args.get("unique"):
        return True
    create = index.parent
    return isinstance(create, exp.Create) and bool(create.args.get("unique"))


# Nodes that produce binary (varbinary) values: HASHBYTES parses to these, and an explicit cast.
def _is_binary_expr(x: exp.Expression) -> bool:
    x = _unwrap_paren(x)
    if isinstance(x, (*_SHA2_NODE_TYPES, exp.MD5, exp.SHA)):
        return True
    if isinstance(x, exp.Cast) and x.to is not None and x.to.this in (exp.DataType.Type.VARBINARY, exp.DataType.Type.BINARY):
        return True
    return False


# --- Issue #7675: SWITCHOFFSET, DATETIME2 UTC date cast, DATEADD/DATEDIFF truncation ---
_SWITCHOFFSET_OFFSET_RE = _re.compile(r"^([+-]?)(\d{1,2}):(\d{2})$")
_DATE_TRUNC_UNITS: dict[str, str] = {
    "YEAR": "year", "YY": "year", "YYYY": "year",
    "MONTH": "month", "MM": "month", "M": "month",
    "DAY": "day", "DD": "day", "D": "day",
    "HOUR": "hour", "HH": "hour",
    "MINUTE": "minute", "MI": "minute", "N": "minute",
}
_TRUNC_BASE_DATE_RE = _re.compile(r"^(\d{4})-(\d{2})-(\d{2})(?:[T ]00:00(?::00(?:\.0+)?)?)?$")
_TRUNC_BASE_DTYPES = (
    exp.DataType.Type.DATE,
    exp.DataType.Type.DATETIME,
    exp.DataType.Type.DATETIME2,
    exp.DataType.Type.SMALLDATETIME,
    exp.DataType.Type.TIMESTAMP,
    exp.DataType.Type.TIMESTAMPTZ,
)


def _is_switchoffset(node: exp.Expression) -> bool:
    return isinstance(node, exp.Anonymous) and (node.name or "").upper() == "SWITCHOFFSET"


def _parse_switchoffset_minutes(expr: exp.Expression) -> int | None:
    """Parse a literal T-SQL SWITCHOFFSET offset ('+00:00', '-07:00', 'UTC', 0, 330, -420)
    into signed integer minutes in [-840, 840], or None if dynamic / unrecognized (#7675)."""
    cur = _unwrap_paren(expr)
    if isinstance(cur, exp.Neg):
        inner = _unwrap_paren(cur.this)
        if isinstance(inner, exp.Literal) and not inner.is_string:
            try:
                val = -int(inner.name)
            except ValueError:
                return None
            return val if -840 <= val <= 840 else None
        return None
    if isinstance(cur, exp.Literal) and not cur.is_string:
        try:
            val = int(cur.name)
        except ValueError:
            return None
        return val if -840 <= val <= 840 else None
    if isinstance(cur, exp.National) or (isinstance(cur, exp.Literal) and cur.is_string):
        raw = (cur.name or "").strip()
        if raw.upper() in ("UTC", "Z"):
            return 0
        m = _SWITCHOFFSET_OFFSET_RE.match(raw)
        if not m:
            return None
        sign = -1 if m.group(1) == "-" else 1
        hours, mins = int(m.group(2)), int(m.group(3))
        if hours > 14 or mins >= 60 or hours * 60 + mins > 840:
            return None
        return sign * (hours * 60 + mins)
    return None


_SWITCHOFFSET_CAST_DTYPES = (
    exp.DataType.Type.DATETIME2,
    exp.DataType.Type.DATETIME,
    exp.DataType.Type.DATE,
    exp.DataType.Type.SMALLDATETIME,
    exp.DataType.Type.TIMESTAMP,
)


def _is_switchoffset_in_cast_context(node: exp.Expression) -> bool:
    """True when `SWITCHOFFSET(...)` is directly consumed by a wall-clock cast or date
    truncation/arithmetic operation (`CAST/TRY_CAST(... AS DATETIME2|DATETIME|DATE|TIMESTAMP)`,
    `CONVERT(DATETIME2|DATETIME|DATE|TIMESTAMP, ...)`, `DATEADD`, or `DATEDIFF`), where
    returning naive PostgreSQL `TIMESTAMP` matches T-SQL's wall-clock value (#7675)."""
    child = node
    parent = node.parent
    while isinstance(parent, (exp.Paren, exp.TimeStrToTime)):
        child = parent
        parent = parent.parent
    if isinstance(parent, (exp.Cast, exp.TryCast)):
        return (
            child.arg_key == "this"
            and parent.to is not None
            and parent.to.this in _SWITCHOFFSET_CAST_DTYPES
        )
    if isinstance(parent, exp.Convert):
        return (
            child.arg_key == "expression"
            and isinstance(parent.this, exp.DataType)
            and parent.this.this in _SWITCHOFFSET_CAST_DTYPES
        )
    if isinstance(parent, exp.DateAdd):
        return child.arg_key == "this"
    if isinstance(parent, exp.DateDiff):
        return child.arg_key in ("this", "expression")
    return False


def _has_dynamic_switchoffset(stmt: exp.Expression) -> bool:
    """True if `stmt` calls SWITCHOFFSET with a non-literal / unsupported offset (#7675)."""
    for node in stmt.find_all(exp.Anonymous):
        if _is_switchoffset(node):
            args = node.expressions or []
            if len(args) != 2 or _parse_switchoffset_minutes(args[1]) is None:
                return True
    return False


def _has_switchoffset_outside_cast(stmt: exp.Expression) -> bool:
    """True if `stmt` calls literal-offset SWITCHOFFSET outside a wall-clock cast/truncation
    context (`CAST`/`CONVERT` to DATETIME2/DATETIME/DATE/TIMESTAMP, `DATEADD`, `DATEDIFF`),
    where returning naive PostgreSQL `TIMESTAMP` diverges from SQL Server's offset-preserving
    `DATETIMEOFFSET` (#7675)."""
    for node in stmt.find_all(exp.Anonymous):
        if _is_switchoffset(node):
            args = node.expressions or []
            if len(args) == 2 and _parse_switchoffset_minutes(args[1]) is not None:
                if not _is_switchoffset_in_cast_context(node):
                    return True
    return False


def _rewrite_switchoffset(node: exp.Expression) -> exp.Expression:
    """Rewrite T-SQL `SWITCHOFFSET(x, offset)` to PG `AT TIME ZONE` + interval (#7675).

    * Zero / UTC offset ('+00:00', '-00:00', '00:00', '+0:00', '-0:00', 'UTC', 0)
      → `(x AT TIME ZONE 'UTC')`.
    * Non-zero literal offset ('+05:30', '-07:00', 330, -420)
      → `((x AT TIME ZONE 'UTC') + INTERVAL '5 hours 30 minutes')` / `- INTERVAL '7 hours'`.
      Using `AT TIME ZONE 'UTC'` + interval avoids PostgreSQL's POSIX sign-inversion trap
      on `AT TIME ZONE '+05:00'` and yields the exact wall-clock TIMESTAMP at the target offset.
    """
    if not _is_switchoffset(node):
        return node
    args = node.expressions or []
    if len(args) != 2:
        return node
    total_mins = _parse_switchoffset_minutes(args[1])
    if total_mins is None:
        return node
    utc = exp.Paren(this=exp.AtTimeZone(this=args[0].copy(), zone=exp.Literal.string("UTC")))
    if total_mins == 0:
        return utc
    hours, mins = divmod(abs(total_mins), 60)
    if hours and mins:
        iv_text = f"{hours} hours {mins} minutes"
    elif hours:
        iv_text = f"{hours} hours"
    else:
        iv_text = f"{mins} minutes"
    iv = exp.Interval(this=exp.Literal.string(iv_text))
    shifted = exp.Add(this=utc, expression=iv) if total_mins > 0 else exp.Sub(this=utc, expression=iv)
    return exp.Paren(this=shifted)


def _is_utc_at_time_zone(expr: exp.Expression) -> bool:
    """True when `expr` is `(x AT TIME ZONE 'UTC')` (from rewritten SWITCHOFFSET UTC)."""
    inner = _unwrap_paren(expr)
    return (
        isinstance(inner, exp.AtTimeZone)
        and isinstance(inner.args.get("zone"), exp.Literal)
        and inner.args["zone"].is_string
        and (inner.args["zone"].name or "").upper() == "UTC"
    )


def _simplify_utc_datetime2_to_date(node: exp.Expression) -> exp.Expression:
    """Simplify `CAST(CAST((x AT TIME ZONE 'UTC') AS DATETIME2[(n)]) AS DATE)` to
    `CAST((x AT TIME ZONE 'UTC') AS DATE)` (#7675)."""
    if not isinstance(node, exp.Cast) or node.to is None or node.to.this != exp.DataType.Type.DATE:
        return node
    inner = _unwrap_paren(node.this)
    if (
        isinstance(inner, exp.Cast)
        and inner.to is not None
        and inner.to.this == exp.DataType.Type.DATETIME2
        and _is_utc_at_time_zone(inner.this)
    ):
        return exp.Cast(this=inner.this.copy(), to=node.to.copy())
    return node


def _normalize_trunc_base(expr: exp.Expression, unit: str) -> str | None:
    """Normalize a constant fixed-point date base in `DATEADD(u, DATEDIFF(u, base, x), base)`
    to a canonical `'YYYY-MM-DD'` key, or None if non-constant / misaligned with `unit` (#7675)."""
    cur = _unwrap_time_str(_unwrap_paren(expr))
    if isinstance(cur, exp.Cast) and cur.to is not None and cur.to.this in _TRUNC_BASE_DTYPES:
        cur = _unwrap_paren(cur.this)
    elif isinstance(cur, exp.Convert) and isinstance(cur.this, exp.DataType) and cur.this.this in _TRUNC_BASE_DTYPES:
        cur = _unwrap_paren(cur.expression)
    if isinstance(cur, exp.Literal) and not cur.is_string and cur.name == "0":
        return "1900-01-01"
    if isinstance(cur, exp.National) or (isinstance(cur, exp.Literal) and cur.is_string):
        m = _TRUNC_BASE_DATE_RE.match((cur.name or "").strip())
        if not m:
            return None
        year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if unit == "year" and (month != 1 or day != 1):
            return None
        if unit == "month" and day != 1:
            return None
        return f"{year:04d}-{month:02d}-{day:02d}"
    return None


def _rewrite_dateadd_datediff_trunc(node: exp.Expression) -> exp.Expression:
    """Rewrite T-SQL's `DATEADD(<unit>, DATEDIFF(<unit>, <base>, x), <base>)` truncation idiom
    to PostgreSQL `DATE_TRUNC('<unit>', x)` when both units canonically match and both `<base>`
    expressions denote the same fixed reference point (#7675)."""
    if not isinstance(node, exp.DateAdd):
        return node
    add_unit = _DATE_TRUNC_UNITS.get((node.text("unit") or "").upper())
    if not add_unit:
        return node
    diff = _unwrap_paren(node.expression)
    if not isinstance(diff, exp.DateDiff):
        return node
    diff_unit = _DATE_TRUNC_UNITS.get((diff.text("unit") or "").upper())
    if diff_unit != add_unit:
        return node
    base1 = _normalize_trunc_base(node.this, add_unit)
    base2 = _normalize_trunc_base(diff.expression, add_unit)
    if base1 is None or base1 != base2:
        return node
    target = _unwrap_time_str(diff.this).copy()
    return exp.Anonymous(this="DATE_TRUNC", expressions=[exp.Literal.string(add_unit), target])


def _drop_targets(drop_node: exp.Drop) -> list[exp.Expression]:
    """Return the target node(s) of an `exp.Drop` across sqlglot 27.x (`this`) and 30.x (`tables`)."""
    if drop_node.this is not None:
        return [drop_node.this]
    return list(drop_node.args.get("tables") or [])


def _drop_target_with_name(target: exp.Expression, new_name: str) -> exp.Expression:
    """Clone a Drop target (`Table`, `Column`, or `Identifier`) with a new identifier name."""
    clone = target.copy()
    ident = exp.to_identifier(new_name, quoted=True)
    if isinstance(clone, exp.Identifier):
        return ident
    clone.set("this", ident)
    return clone


def _is_default_constraint_name(name: str) -> bool:
    """SQL Server default constraints (`DF_*`) have no `pg_constraint` row on PostgreSQL
    (defaults live on column attributes), so they must stay idempotent `DROP CONSTRAINT IF EXISTS`."""
    return name.lower().startswith("df_")


def _is_unguarded_mixed_drop_constraint(action: exp.Expression) -> bool:
    """True for an unguarded (`not exists`) non-default `DROP CONSTRAINT` whose target has uppercase letters."""
    if not (isinstance(action, exp.Drop) and (action.args.get("kind") or "").upper() == "CONSTRAINT"):
        return False
    if action.args.get("exists"):
        return False
    return any(
        (t.name or "")
        and (t.name or "") != (t.name or "").lower()
        and not _is_default_constraint_name(t.name or "")
        for t in _drop_targets(action)
    )


def _unguarded_mixed_case_drop_constraint_block(
    tbl: exp.Table,
    cname: str,
    *,
    cascade: bool = False,
    restrict: bool = False,
    in_do_block: bool = False,
) -> str:
    """Emit a PG DO block (or PL/pgSQL sub-block when already inside a DO block) for an
    unguarded mixed-case `ALTER TABLE tbl DROP CONSTRAINT [CK_Mixed_Case]`. Looks up
    `pg_catalog.pg_constraint` on `to_regclass(...)` for both exact and lowercased spellings
    (preferring exact), drops the matching constraint, and raises an exception if neither
    spelling exists — preserving SQL Server's fail-loudly behavior instead of silently passing
    with `DROP CONSTRAINT IF EXISTS` (#6252)."""
    raw_tbl = tbl.name or ""
    raw_sch = tbl.db or ""
    if raw_sch:
        regclass_arg = _guard_regclass_arg(raw_sch, raw_tbl)
    else:
        regclass_arg = ('"' + raw_tbl.replace('"', '""') + '"').replace("'", "''")
    exact_lit = cname.replace("'", "''")
    lower_lit = cname.lower().replace("'", "''")
    suffix = " CASCADE" if cascade else (" RESTRICT" if restrict else "")
    body = (
        "DECLARE\n"
        f"  v_rel regclass := to_regclass('{regclass_arg}');\n"
        "  v_con name;\n"
        "BEGIN\n"
        "  SELECT conname INTO v_con\n"
        "  FROM pg_catalog.pg_constraint\n"
        "  WHERE conrelid = v_rel\n"
        f"    AND conname IN ('{exact_lit}', '{lower_lit}')\n"
        f"  ORDER BY CASE WHEN conname = '{exact_lit}' THEN 0 ELSE 1 END\n"
        "  LIMIT 1;\n"
        "  IF v_con IS NULL THEN\n"
        f"    RAISE EXCEPTION 'constraint \"%\" (or \"%\") of relation % does not exist', "
        f"'{exact_lit}', '{lower_lit}', COALESCE(v_rel::text, '{regclass_arg}');\n"
        "  END IF;\n"
        f"  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I{suffix}', v_rel, v_con);\n"
        "END"
    )
    return body if in_do_block else f"DO $$\n{body} $$"


def _emit_alter_with_unguarded_mixed_case_drops(
    stmt: exp.Alter,
    *,
    pretty: bool = False,
    in_if_exists_guard: bool = False,
    in_do_block: bool = False,
) -> str | None:
    """When an `ALTER TABLE` outside an `IF EXISTS` guard contains one or more unguarded
    mixed-case `DROP CONSTRAINT` actions, emit strict `DO $$` lookup+drop blocks (raising if
    neither exact nor lowercased spelling exists) interleaved with any remaining actions in order.
    Returns None when no unguarded mixed-case `DROP CONSTRAINT` is present."""
    if in_if_exists_guard or not isinstance(stmt.this, exp.Table):
        return None
    actions = stmt.args.get("actions") or []
    if not any(_is_unguarded_mixed_drop_constraint(a) for a in actions):
        return None

    pieces: list[str] = []
    pending_actions: list[exp.Expression] = []

    def _flush_pending() -> None:
        if not pending_actions:
            return
        sub = stmt.copy()
        sub.comments = None
        sub.set("actions", list(pending_actions))
        pending_actions.clear()
        rendered = sub.sql(dialect=MJPostgres, pretty=pretty, identify=True)
        prelude = _drop_column_prelude(sub)
        pieces.append(f"{prelude}\n{rendered}" if prelude else rendered)

    for action in actions:
        if _is_unguarded_mixed_drop_constraint(action):
            targets = _drop_targets(action)
            uses_this = action.this is not None
            cascade = bool(action.args.get("cascade"))
            restrict = bool(action.args.get("restrict"))
            for t in targets:
                cname = t.name or ""
                if cname and cname != cname.lower() and not _is_default_constraint_name(cname):
                    _flush_pending()
                    pieces.append(
                        _unguarded_mixed_case_drop_constraint_block(
                            stmt.this,
                            cname,
                            cascade=cascade,
                            restrict=restrict,
                            in_do_block=in_do_block,
                        )
                    )
                else:
                    d = action.copy()
                    if uses_this:
                        d.set("this", t.copy())
                    else:
                        d.set("tables", [t.copy()])
                    if _is_default_constraint_name(cname):
                        d.set("exists", True)
                    pending_actions.append(d)
        else:
            pending_actions.append(action)

    _flush_pending()
    if not pieces:
        return None
    body = ";\n".join(pieces)
    if stmt.comments:
        formatted = [f"/* {c.strip().replace('*/', '* /')} */" for c in stmt.comments if c and c.strip()]
        if formatted:
            return "\n".join(formatted) + "\n" + body
    return body


def _rewrite_dual_case_drop_constraint(
    node: exp.Expression,
    *,
    in_if_exists_guard: bool = False,
) -> exp.Expression:
    """For already-guarded `ALTER TABLE t DROP CONSTRAINT IF EXISTS <Name>` (or drops inside an
    `IF EXISTS` guard) where `<Name>` has uppercase letters, emit an idempotent dual-case drop
    (`DROP CONSTRAINT IF EXISTS "Name", DROP CONSTRAINT IF EXISTS "name"`) so baseline lowercase
    PG constraints are dropped cleanly alongside mixed-case ones (#6252 item 4).

    Default constraints (`DF_*`) always become single `DROP CONSTRAINT IF EXISTS` because
    PostgreSQL stores column defaults inline rather than in `pg_constraint`.
    Other unguarded mixed-case `DROP CONSTRAINT` actions are intentionally left unexpanded here so
    `_emit_alter_with_unguarded_mixed_case_drops` can emit a strict `DO $$` block that raises
    if neither spelling exists."""
    if not isinstance(node, exp.Alter):
        return node
    actions = node.args.get("actions") or []
    new_actions: list[exp.Expression] = []
    changed = False
    for action in actions:
        if isinstance(action, exp.Drop) and (action.args.get("kind") or "").upper() == "CONSTRAINT":
            targets = _drop_targets(action)
            if targets and all(_is_default_constraint_name(t.name or "") for t in targets):
                if not action.args.get("exists"):
                    patched = action.copy()
                    patched.set("exists", True)
                    new_actions.append(patched)
                    changed = True
                else:
                    new_actions.append(action)
                continue
            is_guarded = bool(action.args.get("exists")) or in_if_exists_guard
            if not is_guarded:
                new_actions.append(action)
                continue
            uses_this = action.this is not None
            expanded: list[exp.Expression] = []
            any_upper = False
            for t in targets:
                cname = t.name or ""
                if cname and cname != cname.lower():
                    any_upper = True
                    for variant in (cname, cname.lower()):
                        d = action.copy()
                        d.set("exists", True)
                        renamed = _drop_target_with_name(t, variant)
                        if uses_this:
                            d.set("this", renamed)
                        else:
                            d.set("tables", [renamed])
                        expanded.append(d)
                else:
                    if len(targets) > 1:
                        d = action.copy()
                        if uses_this:
                            d.set("this", t.copy())
                        else:
                            d.set("tables", [t.copy()])
                        expanded.append(d)
                    else:
                        expanded.append(action)
            if any_upper:
                new_actions.extend(expanded)
                changed = True
            else:
                new_actions.append(action)
        else:
            new_actions.append(action)
    if changed:
        node.set("actions", new_actions)
    return node


def _convert_style(node: exp.Convert) -> str | None:
    style = node.args.get("style")
    return style.name if isinstance(style, exp.Literal) else None


def _rewrite_binary_convert(node: exp.Expression) -> exp.Expression:
    """SS `CONVERT(VARCHAR(n), <binary>, 2)` → `UPPER(ENCODE(<binary>, 'hex'))`; style 1 adds the
    `0x` prefix. The stock generator reads the style as a DATE format (`TO_CHAR(…, 'YY.MM.DD')`),
    which is wrong for a binary argument (#6538 item 3). Other styles are reported upstream."""
    if not isinstance(node, exp.Convert) or not _is_binary_expr(node.expression):
        return node
    style = _convert_style(node)
    if style not in ("1", "2"):
        return node
    hexed = exp.Upper(this=exp.func("ENCODE", node.expression.copy(), exp.Literal.string("hex")))
    if style == "1":
        hexed = exp.DPipe(this=exp.Literal.string("0x"), expression=hexed)
    return exp.Cast(this=hexed, to=node.this.copy()) if isinstance(node.this, exp.DataType) else hexed


def _unsupported_binary_convert(stmt: exp.Expression) -> bool:
    """A CONVERT of a binary value with a style other than 1/2 has no mechanical PG form."""
    for c in stmt.find_all(exp.Convert):
        if _is_binary_expr(c.expression) and _convert_style(c) not in (None, "1", "2"):
            return True
    return False


def _unique_constraints_nulls_not_distinct(node: exp.Expression) -> exp.Expression:
    """Table-level / ALTER ADD `UNIQUE` constraints keep SQL Server NULL semantics (#5194)."""
    if isinstance(node, exp.UniqueColumnConstraint):
        node.set("nulls", True)
    return node


def _is_bool_expr(node: exp.Expression | None, is_bool_fn=None) -> bool:
    """True when `node` is already a boolean-typed expression (literal TRUE/FALSE, predicate,
    or known BIT/BOOLEAN column)."""
    if node is None:
        return False
    inner = _unwrap_paren(node)
    if isinstance(inner, (exp.Boolean, exp.EQ, exp.NEQ, exp.GT, exp.GTE, exp.LT, exp.LTE, exp.And, exp.Or, exp.Not, exp.Is, exp.In, exp.Between, exp.Exists, exp.Like, exp.ILike)):
        return True
    if is_bool_fn is not None and is_bool_fn(inner):
        return True
    return False


def _coerce_bool_if(
    node: exp.If,
    is_bool_fn=None,
    is_numeric_col_fn=None,
    ctx: "_StmtScopeContext | None" = None,
) -> exp.If | None:
    """Coerce `IIF(cond, true_val, false_val)` targeting a BIT/BOOLEAN column when every non-NULL
    outcome arm is a 0/1 literal, boolean expression, nested coercible CASE/IIF, or known numeric
    column and at least one arm is coerced."""
    true_arm = node.args.get("true")
    false_arm = node.args.get("false")
    arms = [a for a in (true_arm, false_arm) if a is not None]
    if not arms:
        return None
    has_coercible = False
    new_true = true_arm
    new_false = false_arm
    for idx, arm in enumerate((true_arm, false_arm)):
        if arm is None:
            continue
        inner = _unwrap_paren(arm)
        if isinstance(inner, exp.Null) or _is_bool_expr(inner, is_bool_fn):
            continue
        coerced_arm = _coerce_bool_value_expr(
            arm,
            is_bool_fn=is_bool_fn,
            is_numeric_col_fn=is_numeric_col_fn,
            ctx=ctx,
        )
        if coerced_arm is None:
            return None
        has_coercible = True
        if idx == 0:
            new_true = coerced_arm
        else:
            new_false = coerced_arm
    if not has_coercible:
        return None
    cloned = node.copy()
    if new_true is not None:
        cloned.set("true", new_true)
    if new_false is not None:
        cloned.set("false", new_false)
    return cloned


def _coerce_bool_case(
    node: exp.Case,
    is_bool_fn=None,
    is_numeric_col_fn=None,
    ctx: "_StmtScopeContext | None" = None,
) -> exp.Case | None:
    """Coerce `CASE WHEN ... THEN 1 ELSE 0 END` → `CASE WHEN ... THEN TRUE ELSE FALSE END`
    when EVERY non-NULL result branch is already a boolean expression, nested coercible CASE/IIF,
    or 0/1 literal and at least one branch is coerced. Leaves non-boolean CASE expressions
    (e.g. THEN 2 / THEN 'yes') untouched."""
    ifs = list(node.args.get("ifs") or [])
    if not ifs:
        return None
    default = node.args.get("default")
    outcomes: list[exp.Expression] = [w.args.get("true") for w in ifs if w.args.get("true") is not None]
    if default is not None:
        outcomes.append(default)
    if not outcomes:
        return None

    has_coercible = False
    for out in outcomes:
        inner = _unwrap_paren(out)
        if _bool_literal(inner) is not None:
            has_coercible = True
        elif isinstance(inner, exp.Case):
            if _coerce_bool_case(inner, is_bool_fn, is_numeric_col_fn, ctx) is not None:
                has_coercible = True
            else:
                return None
        elif isinstance(inner, exp.If):
            if _coerce_bool_if(inner, is_bool_fn, is_numeric_col_fn, ctx) is not None:
                has_coercible = True
            else:
                return None
        elif isinstance(inner, exp.Null) or _is_bool_expr(inner, is_bool_fn):
            continue
        else:
            return None
    if not has_coercible:
        return None

    cloned = node.copy()
    for w in cloned.args.get("ifs") or []:
        t = w.args.get("true")
        if t is None:
            continue
        lit = _bool_literal(t)
        if lit is not None:
            w.set("true", lit)
        else:
            inner_t = _unwrap_paren(t)
            if isinstance(inner_t, exp.Case):
                coerced_nested = _coerce_bool_case(inner_t, is_bool_fn, is_numeric_col_fn, ctx)
                if coerced_nested is not None:
                    w.set("true", coerced_nested)
            elif isinstance(inner_t, exp.If):
                coerced_nested = _coerce_bool_if(inner_t, is_bool_fn, is_numeric_col_fn, ctx)
                if coerced_nested is not None:
                    w.set("true", coerced_nested)
    if cloned.args.get("default") is not None:
        d = cloned.args["default"]
        lit = _bool_literal(d)
        if lit is not None:
            cloned.set("default", lit)
        else:
            inner_d = _unwrap_paren(d)
            if isinstance(inner_d, exp.Case):
                coerced_nested = _coerce_bool_case(inner_d, is_bool_fn, is_numeric_col_fn, ctx)
                if coerced_nested is not None:
                    cloned.set("default", coerced_nested)
            elif isinstance(inner_d, exp.If):
                coerced_nested = _coerce_bool_if(inner_d, is_bool_fn, is_numeric_col_fn, ctx)
                if coerced_nested is not None:
                    cloned.set("default", coerced_nested)
    return cloned


def _expr_has_non_literal_numeric(
    expr: exp.Expression | None,
    ctx: "_StmtScopeContext",
    scope_node: exp.Expression | None,
) -> bool:
    """M23: True when `expr` contains a genuine non-literal numeric source (numeric column,
    aggregate such as MAX/MIN/SUM/COUNT/AVG, arithmetic over a non-literal, numeric CAST over a
    non-literal, or CASE/IIF/COALESCE carrying at least one non-literal numeric arm), distinguishing
    real numeric expressions from bare non-0/1 literals such as `2` or `CASE ... THEN 2 ELSE 0 END`."""
    if expr is None:
        return False
    inner = _unwrap_paren(_unwrap_alias_expr(expr))
    if inner is None or isinstance(inner, exp.Null) or _is_numeric_literal(inner):
        return False
    if isinstance(inner, exp.Column):
        return ctx._expr_type_kind_in_scope(inner, scope_node) == "numeric"
    if isinstance(inner, (exp.Count, exp.Sum, exp.Avg)):
        return True
    if isinstance(inner, (exp.Max, exp.Min)):
        return ctx._expr_type_kind_in_scope(inner.this, scope_node) == "numeric" and _expr_has_non_literal_numeric(
            inner.this, ctx, scope_node
        )
    if isinstance(inner, (exp.Add, exp.Sub, exp.Mul, exp.Div, exp.Mod)):
        return _expr_has_non_literal_numeric(inner.this, ctx, scope_node) or _expr_has_non_literal_numeric(
            inner.expression, ctx, scope_node
        )
    if isinstance(inner, exp.Neg):
        return _expr_has_non_literal_numeric(inner.this, ctx, scope_node)
    if isinstance(inner, (exp.Cast, exp.TryCast)):
        to_t = inner.args.get("to")
        if isinstance(to_t, exp.DataType) and _classify_dtype_ast(to_t) == "numeric":
            return not _is_numeric_literal(_unwrap_paren(inner.this))
        return False
    convert_cls = getattr(exp, "Convert", None)
    if convert_cls is not None and isinstance(inner, convert_cls) and isinstance(inner.this, exp.DataType):
        if _classify_dtype_ast(inner.this) == "numeric":
            return not _is_numeric_literal(_unwrap_paren(inner.expression))
        return False
    if isinstance(inner, exp.Case):
        if ctx._expr_type_kind_in_scope(inner, scope_node) != "numeric":
            return False
        arms = [w.args.get("true") for w in (inner.args.get("ifs") or []) if w.args.get("true") is not None]
        if inner.args.get("default") is not None:
            arms.append(inner.args["default"])
        return any(_expr_has_non_literal_numeric(a, ctx, scope_node) for a in arms)
    if isinstance(inner, exp.If):
        if ctx._expr_type_kind_in_scope(inner, scope_node) != "numeric":
            return False
        arms = [a for a in (inner.args.get("true"), inner.args.get("false")) if a is not None]
        return any(_expr_has_non_literal_numeric(a, ctx, scope_node) for a in arms)
    if isinstance(inner, exp.Coalesce):
        if ctx._expr_type_kind_in_scope(inner, scope_node) != "numeric":
            return False
        args = ([inner.this] if inner.this is not None else []) + list(inner.args.get("expressions") or [])
        return any(_expr_has_non_literal_numeric(a, ctx, scope_node) for a in args)
    if isinstance(inner, exp.Subquery) and isinstance(inner.this, (exp.Select, exp.SetOperation)):
        return _subquery_has_non_literal_numeric(inner, ctx)
    return False


def _coerce_bool_value_expr(
    expr: exp.Expression,
    *,
    is_bool_fn=None,
    is_numeric_col_fn=None,
    ctx: "_StmtScopeContext | None" = None,
) -> exp.Expression | None:
    """Coerce an expression targeting a known BIT/BOOLEAN column:
    - bare or parenthesized `0`/`1` → `FALSE`/`TRUE`
    - `CASE WHEN ... THEN 1 ELSE 0 END` and `IIF(cond, 1, 0)` (including nested CASE/IIF)
    - `COALESCE(...)` when every argument is NULL, boolean, or a 0/1 literal
    - scalar subquery `(SELECT 1)` / `(SELECT CASE ...)` or numeric scalar subquery `(SELECT MAX(Flag) FROM I)`
    - known numeric column or non-literal numeric expression (e.g. `I.Flag`, `MAX(A)`, numeric `CASE`,
      numeric `IIF`, numeric `COALESCE`) → `(<expr> <> 0)` (preserving NULL → NULL).
      Never coerces text/other columns like NVARCHAR or bare non-0/1 literals like `2`."""
    lit = _bool_literal(expr)
    if lit is not None:
        return lit
    inner = _unwrap_paren(expr)
    if isinstance(inner, exp.Case):
        coerced_case = _coerce_bool_case(inner, is_bool_fn, is_numeric_col_fn, ctx)
        if coerced_case is not None:
            return coerced_case
    elif isinstance(inner, exp.If):
        coerced_if = _coerce_bool_if(inner, is_bool_fn, is_numeric_col_fn, ctx)
        if coerced_if is not None:
            return coerced_if
    elif isinstance(inner, exp.Coalesce):
        args = ([inner.this] if inner.this is not None else []) + list(inner.args.get("expressions") or [])
        if args and all(
            _bool_literal(a) is not None
            or isinstance(_unwrap_paren(a), exp.Null)
            or (is_bool_fn is not None and is_bool_fn(a))
            for a in args
        ):
            if any(_bool_literal(a) is not None for a in args):
                cloned = inner.copy()
                if cloned.this is not None:
                    cl = _bool_literal(cloned.this)
                    if cl is not None:
                        cloned.set("this", cl)
                cexprs = cloned.args.get("expressions")
                if cexprs:
                    cloned.set("expressions", [(_bool_literal(e) or e) for e in cexprs])
                return cloned
    elif isinstance(inner, exp.Subquery) and isinstance(inner.this, (exp.Select, exp.SetOperation)):
        if ctx is not None:
            cls = _subquery_col0_classification(inner, ctx)
            if cls == "pure_bool_01":
                if _coerce_insert_source(inner.this, [0], is_bool_fn=is_bool_fn, is_numeric_col_fn=None, ctx=ctx):
                    return expr
                return None
            if cls == "numeric" and _subquery_has_non_literal_numeric(inner, ctx):
                cloned_subq = inner.copy()
                _cast_bool_leaves_to_int(cloned_subq, ctx)
                return exp.Paren(this=exp.NEQ(this=cloned_subq, expression=exp.Literal.number(0)))
            return None
        if _coerce_insert_source(inner.this, [0], is_bool_fn=is_bool_fn, is_numeric_col_fn=is_numeric_col_fn):
            return expr
        return None
    if is_numeric_col_fn is not None:
        if ctx is not None:
            scope = ctx._enclosing_query_scope(expr)
            if (
                ctx._expr_type_kind_in_scope(inner, scope) == "numeric"
                and _expr_has_non_literal_numeric(inner, ctx, scope)
            ):
                return exp.Paren(this=exp.NEQ(this=inner.copy(), expression=exp.Literal.number(0)))
        elif isinstance(inner, exp.Column) and is_numeric_col_fn(inner):
            return exp.Paren(this=exp.NEQ(this=inner.copy(), expression=exp.Literal.number(0)))
    return None


def _coerce_bool_projection(
    expr: exp.Expression,
    *,
    is_bool_fn=None,
    is_numeric_col_fn=None,
    ctx: "_StmtScopeContext | None" = None,
) -> exp.Expression | None:
    """Coerce a SELECT projection or VALUES element targeting a known BIT/BOOLEAN column:
    handles aliases, `0`/`1`, `CASE`, `IIF`, `COALESCE`, scalar `(SELECT ...)`, and numeric column projections."""
    if isinstance(expr, exp.Alias):
        coerced_inner = _coerce_bool_projection(
            expr.this, is_bool_fn=is_bool_fn, is_numeric_col_fn=is_numeric_col_fn, ctx=ctx
        )
        if coerced_inner is not None:
            expr.set("this", coerced_inner)
            return expr
        return None
    return _coerce_bool_value_expr(
        expr, is_bool_fn=is_bool_fn, is_numeric_col_fn=is_numeric_col_fn, ctx=ctx
    )


def _collect_leaf_selects(source: exp.Expression | None) -> list[exp.Select] | None:
    """Collect all leaf `exp.Select` branches of a query or `SetOperation` tree.
    Returns None if any branch is not a `Select` / `SetOperation` / `Subquery`."""
    cur = source
    while isinstance(cur, exp.Subquery):
        cur = cur.this
    if isinstance(cur, exp.Select):
        return [cur]
    if isinstance(cur, exp.SetOperation):
        left = _collect_leaf_selects(cur.this)
        right = _collect_leaf_selects(cur.expression)
        if left is None or right is None:
            return None
        return left + right
    return None


def _unwrap_alias_expr(expr: exp.Expression | None) -> exp.Expression | None:
    if isinstance(expr, exp.Alias):
        return expr.this
    return expr


def _is_pure_bool_or_01_expr(expr: exp.Expression | None, ctx: "_StmtScopeContext", scope_node: exp.Expression) -> bool:
    """True when `expr` is NULL, already boolean, a 0/1 literal, or a CASE/COALESCE composed solely
    of those — so coercing 0/1 → FALSE/TRUE in-place never alters set-op or IN-list semantics."""
    if expr is None:
        return False
    inner = _unwrap_paren(_unwrap_alias_expr(expr))
    if isinstance(inner, exp.Null):
        return True
    if _bool_literal(inner) is not None:
        return True
    if isinstance(inner, exp.Case):
        arms = [w.args.get("true") for w in (inner.args.get("ifs") or []) if w.args.get("true") is not None]
        if inner.args.get("default") is not None:
            arms.append(inner.args["default"])
        return bool(arms) and all(_is_pure_bool_or_01_expr(a, ctx, scope_node) for a in arms)
    if isinstance(inner, exp.If):
        arms = [a for a in (inner.args.get("true"), inner.args.get("false")) if a is not None]
        return bool(arms) and all(_is_pure_bool_or_01_expr(a, ctx, scope_node) for a in arms)
    if isinstance(inner, exp.Coalesce):
        args = ([inner.this] if inner.this is not None else []) + list(inner.args.get("expressions") or [])
        return bool(args) and all(_is_pure_bool_or_01_expr(a, ctx, scope_node) for a in args)
    return ctx._expr_type_kind_in_scope(inner, scope_node) == "bool"


def _is_numeric_compat_expr(expr: exp.Expression | None, ctx: "_StmtScopeContext", scope_node: exp.Expression) -> bool:
    """True when `expr` is NULL, numeric (numeric column, numeric literal, arithmetic, numeric cast,
    numeric aggregate), or boolean (which can be cast to INT when combined with numeric in SQL Server)."""
    if expr is None:
        return False
    inner = _unwrap_paren(_unwrap_alias_expr(expr))
    if isinstance(inner, exp.Null):
        return True
    if _is_numeric_literal(inner):
        return True
    kind = ctx._expr_type_kind_in_scope(inner, scope_node)
    return kind in ("numeric", "bool")


def _select_has_any_star(sel: exp.Select) -> bool:
    return any(
        isinstance(proj, exp.Star) or (isinstance(proj, exp.Column) and isinstance(proj.this, exp.Star))
        for proj in sel.expressions
    )


def _select_has_star_at_or_before(sel: exp.Select, max_pos: int) -> bool:
    for idx, proj in enumerate(sel.expressions):
        if idx > max_pos:
            break
        if isinstance(proj, exp.Star) or (isinstance(proj, exp.Column) and isinstance(proj.this, exp.Star)):
            return True
    return False


def _ordered_columns_for_table(schema: str, table: str) -> list[str] | None:
    """Return exact ordered original-case column names for `(schema, table)` if known from DDL
    or cross-file `MJ_EXTRA_TABLE_COLS_FILE`."""
    s = _canonical_schema(schema)
    t = (table or "").lower()
    if not t:
        return None
    if s:
        if (s, t) in _TABLE_COLS_ORDER:
            return list(_TABLE_COLS_ORDER[(s, t)])
        if ("", t) in _TABLE_COLS_ORDER:
            return list(_TABLE_COLS_ORDER[("", t)])
        return None
    if ("", t) in _TABLE_COLS_ORDER:
        return list(_TABLE_COLS_ORDER[("", t)])
    if _DEFAULT_SCHEMA and (_DEFAULT_SCHEMA, t) in _TABLE_COLS_ORDER:
        return list(_TABLE_COLS_ORDER[(_DEFAULT_SCHEMA, t)])
    matches = [cols for (sch, tbl), cols in _TABLE_COLS_ORDER.items() if tbl == t]
    if len(matches) == 1:
        return list(matches[0])
    return None


def _from_item_qualifier(fi: exp.Expression) -> str | None:
    """Return the exposed table/alias qualifier for a FROM/JOIN source item, if any."""
    if isinstance(fi, exp.Table):
        return fi.alias or fi.name or None
    if fi.alias:
        return fi.alias
    if isinstance(fi, exp.Lateral) and isinstance(fi.this, (exp.Subquery, exp.Values)) and fi.this.alias:
        return fi.this.alias
    return None


def _compute_expanded_select_exprs(
    sel: exp.Select,
    ctx: "_StmtScopeContext",
    *,
    require_star_before: int | None = None,
    expand_all: bool = False,
) -> tuple[list[exp.Expression] | None, bool, int | None]:
    """Expand `*` / `tbl.*` projections using ordered table/CTE metadata without mutating `sel`.
    When `expand_all=True`, every star in `sel` must resolve; otherwise only stars at or before
    `require_star_before` are required. Returns `(new_exprs_or_None, expanded_any, unresolved_idx)`."""
    alias_to_src, local_sources = ctx._get_scope_bindings(sel)
    frm = sel.args.get("from_") or sel.args.get("from")
    from_items: list[exp.Expression] = []

    def collect_from_item(item: exp.Expression | None) -> None:
        if item is None:
            return
        from_items.append(item)
        for j in item.args.get("joins") or []:
            if isinstance(j, exp.Join) and j.this is not None:
                collect_from_item(j.this)

    if frm is not None and frm.this is not None:
        collect_from_item(frm.this)
    for j in sel.args.get("joins") or []:
        if isinstance(j, exp.Join) and j.this is not None:
            collect_from_item(j.this)

    def expand_source(src: tuple, qual_ident: str | None) -> list[exp.Expression] | None:
        if src[0] == "table":
            cols = _ordered_columns_for_table(src[1], src[2])
            if not cols:
                return None
            return [exp.column(c, table=qual_ident) for c in cols]
        if src[0] == "virtual":
            if len(src) > 5 and src[5]:
                return None
            ordered = src[6] if len(src) > 6 else None
            if not ordered:
                return None
            return [exp.column(c, table=qual_ident) for c in ordered]
        return None

    def must_resolve(cur_pos: int) -> bool:
        if expand_all:
            return True
        return require_star_before is not None and cur_pos <= require_star_before

    new_exprs: list[exp.Expression] = []
    expanded_any = False
    for proj in sel.expressions:
        cur_pos = len(new_exprs)
        if isinstance(proj, exp.Column) and isinstance(proj.this, exp.Star):
            qual_raw = proj.table or ""
            qual_low = qual_raw.lower()
            src = alias_to_src.get(qual_low)
            expanded = expand_source(src, qual_raw or None) if src is not None else None
            if expanded is None:
                if must_resolve(cur_pos):
                    return (None, False, cur_pos)
                new_exprs.append(proj)
            else:
                new_exprs.extend(expanded)
                expanded_any = True
        elif isinstance(proj, exp.Star):
            if not local_sources or len(local_sources) != len(from_items):
                if must_resolve(cur_pos):
                    return (None, False, cur_pos)
                new_exprs.append(proj)
                continue
            star_parts: list[tuple[str | None, list[exp.Expression]]] = []
            ok = True
            use_qual = len(local_sources) > 1
            for s_idx, src in enumerate(local_sources):
                q_ident = _from_item_qualifier(from_items[s_idx]) if use_qual else None
                part = expand_source(src, q_ident)
                if part is None:
                    ok = False
                    break
                star_parts.append((q_ident, part))
            if ok and use_qual:
                # Fail closed if any unaliased source has a column colliding with another source
                seen_cols: dict[str, int] = {}
                for _q, part in star_parts:
                    for col_expr in part:
                        cn = (col_expr.name or "").lower()
                        seen_cols[cn] = seen_cols.get(cn, 0) + 1
                for q, part in star_parts:
                    if q is None and any(seen_cols.get((c.name or "").lower(), 0) > 1 for c in part):
                        ok = False
                        break
            if not ok:
                if must_resolve(cur_pos):
                    return (None, False, cur_pos)
                new_exprs.append(proj)
            else:
                for _q, part in star_parts:
                    new_exprs.extend(part)
                expanded_any = True
        else:
            new_exprs.append(proj)

    return (new_exprs, expanded_any, None)


def _expand_stars_in_select_for_insert(
    sel: exp.Select,
    bool_pos: list[int],
    ctx: "_StmtScopeContext",
    *,
    expand_all: bool = False,
) -> tuple[bool, int | None]:
    """M17 + H7: Expand `tbl.*` / `*` projections using ordered table/CTE metadata whenever any
    star precedes or overlaps a boolean target position — or ALL stars when `expand_all=True`
    (required for DISTINCT / ORDER BY / LIMIT / GROUP BY / set-operation derived-table wrapping).
    Returns `(expanded_any, first_unresolved_star_idx)`."""
    if not bool_pos:
        return (False, None)
    max_bp = max(bool_pos)
    if expand_all:
        if not _select_has_any_star(sel):
            return (False, None)
    else:
        if not _select_has_star_at_or_before(sel, max_bp):
            return (False, None)

    new_exprs, expanded_any, unresolved_idx = _compute_expanded_select_exprs(
        sel,
        ctx,
        require_star_before=max_bp,
        expand_all=expand_all,
    )
    if unresolved_idx is not None:
        return (False, unresolved_idx)
    if expanded_any and new_exprs is not None:
        sel.set("expressions", new_exprs)
    return (expanded_any, None)


def _select_needs_outer_bool_wrap(sel: exp.Select) -> bool:
    """H10: True when `sel` carries DISTINCT, ORDER BY, LIMIT/TOP, OFFSET, GROUP BY, HAVING, or
    QUALIFY such that coercing an integer column/expression into boolean inside `sel` could alter
    distinctness or ordering."""
    return bool(
        sel.args.get("distinct")
        or sel.args.get("order")
        or sel.args.get("limit")
        or sel.args.get("offset")
        or sel.args.get("group")
        or sel.args.get("having")
        or sel.args.get("qualify")
    )


def _wrap_select_for_insert(
    sel: exp.Select,
    bool_pos: list[int],
    ctx: "_StmtScopeContext",
) -> exp.Select | None:
    """H10: Preserve DISTINCT / ORDER BY / LIMIT / GROUP BY semantics by running the original SELECT
    untouched inside a derived table with explicit derived-table column aliases `AS _mj_ins(_mj_c0, ...)`
    and applying boolean coercion in the outer projection."""
    if not _select_needs_outer_bool_wrap(sel):
        return None
    exprs = list(sel.expressions)
    width = len(exprs)
    if width == 0 or any(
        isinstance(e, exp.Star) or (isinstance(e, exp.Column) and isinstance(e.this, exp.Star))
        for e in exprs
    ):
        return None

    deferred_numeric_pos: set[int] = set()
    for pos in bool_pos:
        if pos >= width:
            continue
        val = _unwrap_alias_expr(exprs[pos])
        if val is None:
            continue
        if ctx._expr_type_kind_in_scope(val, sel) == "bool":
            continue
        if _is_pure_bool_or_01_expr(exprs[pos], ctx, sel):
            continue
        if _is_numeric_compat_expr(exprs[pos], ctx, sel) and _expr_has_non_literal_numeric(exprs[pos], ctx, sel):
            deferred_numeric_pos.add(pos)
        else:
            return None

    if not deferred_numeric_pos:
        return None

    pure_pos = [
        pos for pos in bool_pos
        if pos < width and pos not in deferred_numeric_pos and _is_pure_bool_or_01_expr(exprs[pos], ctx, sel)
    ]
    if pure_pos:
        _coerce_insert_source(sel, pure_pos, is_bool_fn=ctx.is_bool, is_numeric_col_fn=None, ctx=ctx)

    sub_alias = "_mj_ins"
    col_aliases = [f"_mj_c{idx}" for idx in range(width)]
    outer_exprs: list[exp.Expression] = []
    for idx, alias_name in enumerate(col_aliases):
        col_ref = exp.column(alias_name, table=sub_alias)
        if idx in deferred_numeric_pos:
            outer_exprs.append(exp.Paren(this=exp.NEQ(this=col_ref, expression=exp.Literal.number(0))))
        else:
            outer_exprs.append(col_ref)

    subq = exp.Subquery(
        this=sel,
        alias=exp.TableAlias(
            this=exp.to_identifier(sub_alias),
            columns=[exp.to_identifier(a) for a in col_aliases],
        ),
    )
    return exp.Select(expressions=outer_exprs).from_(subq)


def _coerce_insert_source(
    source: exp.Expression | None,
    bool_pos: list[int],
    *,
    is_bool_fn=None,
    is_numeric_col_fn=None,
    ctx: "_StmtScopeContext | None" = None,
) -> bool:
    """Recursively coerce boolean targets at `bool_pos` across VALUES, SELECT, SetOperation
    (UNION / EXCEPT / INTERSECT), and Subquery. Returns True if any expression changed."""
    if source is None:
        return False
    if isinstance(source, exp.Values):
        any_changed = False
        for tup in source.expressions:
            if not isinstance(tup, exp.Tuple):
                continue
            new_exprs = list(tup.expressions)
            changed = False
            for i in bool_pos:
                if i < len(new_exprs):
                    coerced = _coerce_bool_projection(
                        new_exprs[i],
                        is_bool_fn=is_bool_fn,
                        is_numeric_col_fn=is_numeric_col_fn,
                        ctx=ctx,
                    )
                    if coerced is not None:
                        new_exprs[i] = coerced
                        changed = True
            if changed:
                tup.set("expressions", new_exprs)
                any_changed = True
        return any_changed
    if isinstance(source, exp.Select):
        exprs = list(source.expressions)
        first_star = next(
            (
                idx for idx, e in enumerate(exprs)
                if isinstance(e, exp.Star) or (isinstance(e, exp.Column) and isinstance(e.this, exp.Star))
            ),
            len(exprs),
        )
        changed = False
        for i in bool_pos:
            if i < first_star and i < len(exprs):
                coerced = _coerce_bool_projection(
                    exprs[i],
                    is_bool_fn=is_bool_fn,
                    is_numeric_col_fn=is_numeric_col_fn,
                    ctx=ctx,
                )
                if coerced is not None:
                    exprs[i] = coerced
                    changed = True
        if changed:
            source.set("expressions", exprs)
        return changed
    if isinstance(source, exp.SetOperation):
        c1 = _coerce_insert_source(
            source.this, bool_pos, is_bool_fn=is_bool_fn, is_numeric_col_fn=None, ctx=ctx
        )
        c2 = _coerce_insert_source(
            source.expression, bool_pos, is_bool_fn=is_bool_fn, is_numeric_col_fn=None, ctx=ctx
        )
        return c1 or c2
    if isinstance(source, exp.Subquery):
        return _coerce_insert_source(
            source.this, bool_pos, is_bool_fn=is_bool_fn, is_numeric_col_fn=is_numeric_col_fn, ctx=ctx
        )
    return False


def _wrap_numeric_setop_for_insert(
    setop: exp.SetOperation,
    bool_pos: list[int],
    ctx: "_StmtScopeContext",
) -> exp.Select | None:
    """When `INSERT INTO B(...bool_cols...) SELECT ... UNION/EXCEPT/INTERSECT ...` has numeric
    columns or non-0/1 literals at any `bool_pos`, keep the set operation in integer arithmetic
    (casting any boolean branch at that position to INT so PG matches branch types) and convert
    the resulting integer column to BOOLEAN (`<> 0`) ONLY AFTER the set operation completes.
    M18: Preserve inner leaf aliases (keeping `ORDER BY <alias>` valid) by placing column aliases
    on the derived table `AS _mj_set(_mj_c0, ...)` instead of renaming leaf expressions."""
    leaves = _collect_leaf_selects(setop)
    if not leaves:
        return None
    for leaf in leaves:
        _expanded, unresolved_star = _expand_stars_in_select_for_insert(leaf, bool_pos, ctx, expand_all=True)
        if unresolved_star is not None:
            return None
    width = len(leaves[0].expressions)
    if width == 0 or any(len(leaf.expressions) != width for leaf in leaves):
        return None
    if any(
        isinstance(e, exp.Star) or (isinstance(e, exp.Column) and isinstance(e.this, exp.Star))
        for leaf in leaves
        for e in leaf.expressions
    ):
        return None

    deferred_pos: set[int] = set()
    pure_bool_pos: list[int] = []
    for pos in bool_pos:
        if pos >= width:
            continue
        if all(_is_pure_bool_or_01_expr(leaf.expressions[pos], ctx, leaf) for leaf in leaves):
            pure_bool_pos.append(pos)
            continue
        if all(_is_numeric_compat_expr(leaf.expressions[pos], ctx, leaf) for leaf in leaves):
            deferred_pos.add(pos)
            continue
        return None

    if not deferred_pos:
        return None

    if pure_bool_pos:
        for leaf in leaves:
            _coerce_insert_source(leaf, pure_bool_pos, is_bool_fn=ctx.is_bool, is_numeric_col_fn=None, ctx=ctx)

    for pos in deferred_pos:
        for leaf in leaves:
            expr = leaf.expressions[pos]
            val = _unwrap_alias_expr(expr)
            if val is not None and ctx._expr_type_kind_in_scope(val, leaf) == "bool":
                cast_int = exp.Cast(this=val.copy(), to=exp.DataType.build("INT"))
                if isinstance(expr, exp.Alias):
                    expr.set("this", cast_int)
                else:
                    new_exprs = list(leaf.expressions)
                    new_exprs[pos] = cast_int
                    leaf.set("expressions", new_exprs)

    col_aliases = [f"_mj_c{idx}" for idx in range(width)]
    sub_alias = "_mj_set"
    outer_exprs: list[exp.Expression] = []
    for idx, alias_name in enumerate(col_aliases):
        col_ref = exp.column(alias_name, table=sub_alias)
        if idx in deferred_pos:
            outer_exprs.append(exp.Paren(this=exp.NEQ(this=col_ref, expression=exp.Literal.number(0))))
        else:
            outer_exprs.append(col_ref)

    subq = exp.Subquery(
        this=setop,
        alias=exp.TableAlias(
            this=exp.to_identifier(sub_alias),
            columns=[exp.to_identifier(a) for a in col_aliases],
        ),
    )
    return exp.Select(expressions=outer_exprs).from_(subq)


def _rewrite_insert_booleans(node: exp.Expression) -> exp.Expression:
    """In `INSERT INTO t (…cols…) VALUES (…)` and `INSERT INTO t (…cols…) SELECT … [UNION/EXCEPT/INTERSECT …]`,
    coerce 1/0, CASE, IIF, COALESCE, scalar subqueries, and known numeric column projections for any target column
    known to be BIT/BOOLEAN (schema-aware file-level + MJ_EXTRA_BIT_COLS registry)."""
    if not isinstance(node, exp.Insert) or not isinstance(node.this, exp.Schema):
        return node
    tbl = node.this.this
    if not isinstance(tbl, exp.Table) or not tbl.name:
        return node
    tschema = _table_schema_lower(tbl)
    tname = tbl.name.lower()
    cols = [c.name.lower() for c in node.this.expressions]
    bool_pos = [i for i, c in enumerate(cols) if _col_bool_status(tschema, tname, c) is True]
    if not bool_pos:
        return node
    ctx = _StmtScopeContext(node)
    src = node.expression
    if isinstance(src, exp.SetOperation):
        wrapped = _wrap_numeric_setop_for_insert(src, bool_pos, ctx)
        if wrapped is not None:
            node.set("expression", wrapped)
            return node
        leaves = _collect_leaf_selects(src)
        if leaves:
            for leaf in leaves:
                _expand_stars_in_select_for_insert(leaf, bool_pos, ctx)
            if any(_select_has_star_at_or_before(leaf, max(bool_pos)) for leaf in leaves):
                return node
            pure_pos = [
                pos for pos in bool_pos
                if all(
                    pos < len(leaf.expressions) and _is_pure_bool_or_01_expr(leaf.expressions[pos], ctx, leaf)
                    for leaf in leaves
                )
            ]
            if pure_pos:
                _coerce_insert_source(src, pure_pos, is_bool_fn=ctx.is_bool, is_numeric_col_fn=None, ctx=ctx)
        return node
    if isinstance(src, exp.Select):
        needs_wrap = _select_needs_outer_bool_wrap(src)
        _expanded, unresolved_star = _expand_stars_in_select_for_insert(
            src, bool_pos, ctx, expand_all=needs_wrap
        )
        if unresolved_star is not None:
            safe_pos = [p for p in bool_pos if p < unresolved_star]
            if safe_pos:
                _coerce_insert_source(
                    src,
                    safe_pos,
                    is_bool_fn=ctx.is_bool,
                    # H7: Never coerce numeric columns inside DISTINCT/ORDER BY/LIMIT/GROUP BY
                    # when a trailing star prevented wrapping — fail closed via BOOL-INT-RESIDUAL.
                    is_numeric_col_fn=None if needs_wrap else ctx.is_known_numeric_col,
                    ctx=ctx,
                )
            return node
        if needs_wrap:
            wrapped_sel = _wrap_select_for_insert(src, bool_pos, ctx)
            if wrapped_sel is not None:
                node.set("expression", wrapped_sel)
                return node
            # Pure 0/1 / bool targets do not alter DISTINCT/ORDER semantics; numeric targets that
            # could not be wrapped must fail closed rather than coerce inside DISTINCT/ORDER BY.
            _coerce_insert_source(src, bool_pos, is_bool_fn=ctx.is_bool, is_numeric_col_fn=None, ctx=ctx)
            return node
    elif isinstance(src, exp.Subquery) and isinstance(src.this, exp.Select):
        needs_wrap = _select_needs_outer_bool_wrap(src.this)
        _expanded, unresolved_star = _expand_stars_in_select_for_insert(
            src.this, bool_pos, ctx, expand_all=needs_wrap
        )
        if unresolved_star is not None:
            safe_pos = [p for p in bool_pos if p < unresolved_star]
            if safe_pos:
                _coerce_insert_source(
                    src.this,
                    safe_pos,
                    is_bool_fn=ctx.is_bool,
                    is_numeric_col_fn=None if needs_wrap else ctx.is_known_numeric_col,
                    ctx=ctx,
                )
            return node
        if needs_wrap:
            wrapped_sel = _wrap_select_for_insert(src.this, bool_pos, ctx)
            if wrapped_sel is not None:
                node.set("expression", wrapped_sel)
                return node
            _coerce_insert_source(src.this, bool_pos, is_bool_fn=ctx.is_bool, is_numeric_col_fn=None, ctx=ctx)
            return node
    _coerce_insert_source(
        src,
        bool_pos,
        is_bool_fn=ctx.is_bool,
        is_numeric_col_fn=ctx.is_known_numeric_col,
        ctx=ctx,
    )
    return node


def _is_isjson(node: exp.Expression) -> bool:
    return isinstance(node, exp.Anonymous) and (node.name or "").upper() == "ISJSON"


def _contains_isjson_call(node: exp.Expression) -> bool:
    """True if `node`'s subtree contains a genuine ISJSON(...) call. Distinguishes the CHECK
    predicate `ISJSON(x)` from a column merely NAMED `IsJsonEnabled` or the string literal
    'ISJSON' — neither parses to an exp.Anonymous, so a substring match would false-drop them
    (issue #3252 review). See _is_isjson."""
    return any(_is_isjson(n) for n in node.find_all(exp.Anonymous))


def _rewrite_isjson_eq(node: exp.Expression) -> exp.Expression:
    """SS `ISJSON(x) = 1` / `ISJSON(x) = 0` → PG `x IS JSON` / `x IS NOT JSON`.
    PG has no ISJSON function; it has the SQL:2016 `IS JSON` predicate (PG16+)."""
    if isinstance(node, exp.EQ) and _is_isjson(node.this) and isinstance(node.expression, exp.Literal):
        arg = node.this.expressions[0]
        is_json = exp.Is(this=arg.copy(), expression=exp.JSON())
        return exp.Not(this=is_json) if node.expression.name == "0" else is_json
    return node


def _rewrite_isjson_bare(node: exp.Expression) -> exp.Expression:
    """Bare `ISJSON(x)` predicate (not compared to 1/0) → `x IS JSON`."""
    if _is_isjson(node):
        return exp.Is(this=node.expressions[0].copy(), expression=exp.JSON())
    return node


def _is_outer_join(join: exp.Join) -> bool:
    """True for LEFT/RIGHT/FULL (or explicit OUTER) joins."""
    return (join.side or "").upper() in ("LEFT", "RIGHT", "FULL") or (join.kind or "").upper() == "OUTER"


# sqlglot stores the UPDATE…FROM clause under the `from_` arg key (older versions used
# `from`). Resolve the live key once so the self-aliased-UPDATE rewrite keeps working across
# sqlglot upgrades — a silent miss here leaves `UPDATE alias …` which PG rejects (`relation
# "alias" does not exist`).
_UPDATE_FROM_KEY = "from_" if "from_" in exp.Update.arg_types else "from"
_DELETE_USING_LIST: bool = isinstance(
    sqlglot.parse_one('DELETE FROM "A" USING "B"', read="postgres").args.get("using"),
    list,
)


def _schemas_equivalent_dml(s1: str, s2: str) -> bool:
    """C1: True when canonicalized schemas `s1` and `s2` unambiguously refer to the same schema
    under the active `SET search_path TO <default>, public`."""
    c1 = _canonical_schema(s1)
    c2 = _canonical_schema(s2)
    if c1 == c2:
        return True
    if _DEFAULT_SCHEMA:
        return c1 in ("", _DEFAULT_SCHEMA) and c2 in ("", _DEFAULT_SCHEMA)
    return c1 in ("", FLYWAY_SENTINEL.lower()) and c2 in ("", FLYWAY_SENTINEL.lower())


def _schemas_potentially_same_dml(s1: str, s2: str) -> bool:
    """C1: True when `s1` and `s2` definitely or potentially refer to the same schema at deploy time
    (for instance an unqualified target or Flyway sentinel compared against an explicit schema when
    `_DEFAULT_SCHEMA` is unknown)."""
    if _schemas_equivalent_dml(s1, s2):
        return True
    c1 = _canonical_schema(s1)
    c2 = _canonical_schema(s2)
    if not _DEFAULT_SCHEMA:
        # Without a concrete default schema, `""` or `${flyway:defaultSchema}` could resolve to any schema.
        return c1 in ("", FLYWAY_SENTINEL.lower()) or c2 in ("", FLYWAY_SENTINEL.lower())
    return False


def _extract_dml_joins(stmt: exp.Expression, base: exp.Expression) -> list[exp.Join]:
    """Return all JOIN clauses attached either to `base` (`frm.this` / `del.this`) or directly to `stmt`."""
    joins: list[exp.Join] = []
    for j in base.args.get("joins") or []:
        if isinstance(j, exp.Join):
            joins.append(j)
    for j in stmt.args.get("joins") or []:
        if isinstance(j, exp.Join):
            joins.append(j)
    return joins


def _is_supported_dml_source(node: exp.Expression | None) -> bool:
    """True when `node` is a physical table, a derived SELECT/SetOperation subquery, or an aliased
    VALUES relation that PostgreSQL can reference directly in `UPDATE ... FROM` / `DELETE ... USING`."""
    if isinstance(node, exp.Table):
        return True
    if isinstance(node, exp.Values):
        return bool(node.alias)
    if isinstance(node, exp.Subquery):
        if isinstance(node.this, (exp.Select, exp.SetOperation)):
            return True
        if isinstance(node.this, exp.Values):
            return bool(node.alias or node.this.alias)
    return False


def _as_joinable_dml_source(node: exp.Expression) -> exp.Expression:
    """Wrap `exp.Values` in `exp.Subquery` before attaching `.args['joins']` so both sqlglot 27 and
    30 emit `(VALUES ...) AS v(...) CROSS JOIN ...` rather than dropping or misplacing the alias."""
    if isinstance(node, exp.Values):
        alias = node.args.get("alias")
        inner = node.copy()
        inner.set("alias", None)
        inner.set("joins", None)
        return exp.Subquery(this=inner, alias=alias.copy() if alias is not None else None)
    return node


def _preserve_target_schema(new_target: exp.Table, orig_target: exp.Table) -> None:
    """H9: When collapsing a T-SQL aliased/joined UPDATE/DELETE target onto its FROM/JOIN table,
    preserve the original target's explicit schema qualifier (`db` / `catalog`) so
    `UPDATE [${flyway:defaultSchema}].Item ... FROM [AppData].Item i` never redirects to a
    differently-quoted schema."""
    if orig_target.args.get("db") is not None:
        new_target.set("db", orig_target.args["db"].copy())
    if orig_target.args.get("catalog") is not None:
        new_target.set("catalog", orig_target.args["catalog"].copy())


def _resolve_dml_target(
    target: exp.Table,
    base: exp.Expression,
    joins: list[exp.Join],
) -> tuple[str, int, exp.Table | None]:
    """Strictly resolve a T-SQL DML target (`UPDATE target ... FROM base JOIN ...` or
    `DELETE target FROM base JOIN ...`) against the FROM-clause relations (whether `base` is a
    table or a derived subquery — C1) using exposed aliases, canonicalized schemas, default-schema
    search_path equivalence, and Flyway sentinels.

    Returns:
      - `("base", -1, base)` when unambiguously matching the FROM base table
      - `("join", idx, join_tbl)` when unambiguously matching `joins[idx].this`
      - `("ambiguous", -1, None)` when multiple FROM relations match OR a possible self-update
        cannot be resolved unambiguously (preventing silent uncorrelated all-row UPDATE/DELETE)
      - `("none", -1, None)` when no FROM relation matches."""
    candidates: list[tuple[str, int, exp.Table]] = []
    if isinstance(base, exp.Table):
        candidates.append(("base", -1, base))
    for idx, j in enumerate(joins):
        if isinstance(j.this, exp.Table):
            candidates.append(("join", idx, j.this))

    tgt_schema = _table_schema_lower(target)
    tgt_name = (target.name or "").lower()
    if not tgt_name:
        return ("none", -1, None)

    if tgt_schema:
        exact_matches = [
            c for c in candidates
            if (c[2].name or "").lower() == tgt_name
            and _schemas_equivalent_dml(tgt_schema, _table_schema_lower(c[2]))
        ]
        potential_matches = [
            c for c in candidates
            if (c[2].name or "").lower() == tgt_name
            and _schemas_potentially_same_dml(tgt_schema, _table_schema_lower(c[2]))
        ]
        if len(exact_matches) == 1 and len(potential_matches) == 1:
            return exact_matches[0]
        if len(potential_matches) >= 1:
            return ("ambiguous", -1, None)
        return ("none", -1, None)

    # Unqualified target: match explicit aliases first (`UPDATE i FROM app.Item AS i`).
    aliased_matches = [
        c for c in candidates
        if c[2].alias and c[2].alias.lower() == tgt_name
    ]
    if len(aliased_matches) == 1:
        return aliased_matches[0]
    if len(aliased_matches) > 1:
        return ("ambiguous", -1, None)

    # Next check physical table names (aliased or unaliased: `UPDATE Item FROM ${flyway:defaultSchema}.Item i`
    # or `UPDATE Item FROM Item`). Resolve unambiguously when the candidate's schema matches the
    # active default schema / Flyway sentinel; otherwise report `"ambiguous"` so we NEVER emit an
    # uncorrelated all-row UPDATE against a possible self-target (C1).
    phys_matches = [c for c in candidates if (c[2].name or "").lower() == tgt_name]
    if len(phys_matches) > 1:
        return ("ambiguous", -1, None)
    if len(phys_matches) == 1:
        if _schemas_equivalent_dml("", _table_schema_lower(phys_matches[0][2])):
            return phys_matches[0]
        return ("ambiguous", -1, None)
    return ("none", -1, None)


def _exposed_names_in_scope(scope_node: exp.Expression) -> set[str]:
    """Return lowercased exposed table/subquery names directly declared in `scope_node`'s FROM/JOIN/USING."""
    names: set[str] = set()

    def add_item(item: exp.Expression | None) -> None:
        if isinstance(item, exp.Table):
            exposed = (item.alias or item.name or "").lower()
            if exposed:
                names.add(exposed)
            for j in item.args.get("joins") or []:
                if isinstance(j, exp.Join):
                    add_item(j.this)
        elif isinstance(item, (exp.Subquery, exp.Values, exp.Lateral)):
            exposed = (item.alias or "").lower()
            if not exposed and isinstance(item, exp.Lateral) and isinstance(item.this, (exp.Subquery, exp.Values)):
                exposed = (item.this.alias or "").lower()
            if exposed:
                names.add(exposed)
            for j in item.args.get("joins") or []:
                if isinstance(j, exp.Join):
                    add_item(j.this)

    if isinstance(scope_node, exp.Select):
        frm = scope_node.args.get("from_") or scope_node.args.get("from")
        if frm is not None:
            add_item(frm.this)
        for j in scope_node.args.get("joins") or []:
            if isinstance(j, exp.Join):
                add_item(j.this)
    elif isinstance(scope_node, (exp.Update, exp.Delete)):
        if isinstance(scope_node.this, exp.Table):
            add_item(scope_node.this)
        frm = scope_node.args.get(_UPDATE_FROM_KEY if isinstance(scope_node, exp.Update) else "from_")
        if frm is not None:
            add_item(frm.this)
        for j in scope_node.args.get("joins") or []:
            if isinstance(j, exp.Join):
                add_item(j.this)
        for u in _iter_using_items(scope_node):
            add_item(u)
    return names


def _rewrite_alias_respecting_shadowing(
    node: exp.Expression,
    old_alias_low: str,
    new_alias: str,
    *,
    old_schema_low: str | None = None,
) -> None:
    """Rewrite `exp.Column` table qualifiers matching `old_alias_low` to `new_alias` inside `node`,
    clearing any schema/catalog qualifier (PG forbids schema-qualifying table aliases like
    `"dbo"."Item_mj"`) and stopping whenever a nested `Select`/`Update`/`Delete` redeclares
    `old_alias_low` locally so shadowed inner aliases are preserved."""
    if isinstance(node, exp.Column):
        if node.table and node.table.lower() == old_alias_low:
            if old_schema_low is not None and node.db:
                if not _schemas_equivalent_dml(_canonical_schema(node.db), old_schema_low):
                    return
            node.set("table", exp.to_identifier(new_alias))
            node.set("db", None)
            node.set("catalog", None)
        return
    if isinstance(node, (exp.Select, exp.Update, exp.Delete)):
        if old_alias_low in _exposed_names_in_scope(node):
            return
    for child in node.iter_expressions():
        _rewrite_alias_respecting_shadowing(
            child,
            old_alias_low,
            new_alias,
            old_schema_low=old_schema_low,
        )


def _known_columns_for_table(schema: str, table: str) -> set[str]:
    """Return all known column names (BIT or non-BIT) registered for `(schema, table)`."""
    s = (schema or "").lower()
    t = (table or "").lower()
    cols: set[str] = set()
    for reg in (_BIT_COLS, _NON_BIT_COLS):
        for (rs, rt, rc) in reg:
            if rt != t:
                continue
            if s:
                if rs in (s, ""):
                    cols.add(rc)
            else:
                cols.add(rc)
    return cols


def _iter_outer_unqualified_columns(expr: exp.Expression | None) -> list[exp.Column]:
    """Collect unqualified `exp.Column` nodes in `expr` that belong to the outer query scope
    (stopping at nested `Select`/`Update`/`Delete` boundaries)."""
    out: list[exp.Column] = []
    if expr is None:
        return out

    def walk(node: exp.Expression) -> None:
        if isinstance(node, (exp.Select, exp.Update, exp.Delete)):
            return
        if isinstance(node, exp.Column) and not node.table and node.name:
            out.append(node)
            return
        for child in node.iter_expressions():
            walk(child)

    walk(expr)
    return out


def _choose_unique_self_alias(base_ref: str, stmt: exp.Update) -> str:
    """Choose a `<base_ref>_mj` self-join alias that does not collide with any table/alias in `stmt`."""
    used: set[str] = set()
    for tbl in stmt.find_all(exp.Table):
        if tbl.alias:
            used.add(tbl.alias.lower())
        if tbl.name:
            used.add(tbl.name.lower())
    for subq in stmt.find_all(exp.Subquery):
        if subq.alias:
            used.add(subq.alias.lower())
    candidate = f"{base_ref}_mj"
    suffix = 1
    while candidate.lower() in used:
        candidate = f"{base_ref}_mj{suffix}"
        suffix += 1
    return candidate


def _update_from_gap_kind(stmt: exp.Update) -> str | None:
    """Classify T-SQL `UPDATE ... FROM ...` shapes that cannot be safely rewritten to PostgreSQL.
    Shared with `_rewrite_update_outer_join` and `_rewrite_update_from_alias` via `_resolve_dml_target`.
    Handles both table and derived-table `FROM` roots (C1) and rejects unsupported `APPLY` / non-table
    join sources on base targets as well as joined targets (M25)."""
    frm = stmt.args.get(_UPDATE_FROM_KEY)
    tgt = stmt.this
    if not frm or frm.this is None or not isinstance(tgt, exp.Table):
        return None
    base = frm.this
    joins = _extract_dml_joins(stmt, base)
    # Reject parenthesized non-query FROM roots (e.g. parenthesized joins) or unsupported root shapes
    # whenever joins or target-table references exist so we never emit an uncorrelated all-row UPDATE.
    if not _is_supported_dml_source(base):
        if isinstance(base, exp.Lateral) or any(isinstance(j.this, exp.Lateral) for j in joins):
            return "UPDATE-APPLY"
        tgt_low = (tgt.name or "").lower()
        if joins or any((t.name or "").lower() == tgt_low for t in frm.find_all(exp.Table)):
            return "UPDATE-JOIN"
        return None

    kind, _idx, _matched_tbl = _resolve_dml_target(tgt, base, joins)
    if kind == "ambiguous":
        return "UPDATE-AMBIGUOUS-TARGET"
    if kind == "none":
        return None
    # M25: Reject CROSS/OUTER APPLY (`exp.Lateral`) and any other non-table/subquery join source
    # for BOTH `kind == "base"` and `kind == "join"` before attempting a rewrite that would emit
    # invalid `FROM INNER JOIN LATERAL ... ON TRUE`.
    if any(isinstance(j.this, exp.Lateral) for j in joins):
        return "UPDATE-APPLY"
    if any(not _is_supported_dml_source(j.this) for j in joins):
        return "UPDATE-JOIN"
    has_outer = any(_is_outer_join(j) for j in joins)
    if kind == "join":
        # Target sits on a JOINed relation: INNER joins are rewritable; any outer join is unsafe.
        if has_outer:
            return "UPDATE-OUTER-JOIN"
        return None
    # kind == "base" (guaranteed `isinstance(base, exp.Table)`)
    if not joins or not has_outer:
        return None
    if not _left_joins_only(joins):
        return "UPDATE-OUTER-JOIN"
    # LEFT JOIN self-join rewrite introduces a second copy of `base` (`<alias>_mj`).
    # Any outer-scope unqualified column in WHERE or SET RHS that could belong to `base` must be
    # unambiguously attributable (either known on `base` so we can qualify it, or known on a joined
    # table and absent from `base`). If `base`'s schema is unknown and an unqualified column is
    # unknown on every joined table, refuse to emit an ambiguous PG query.
    base_cols = _known_columns_for_table(_table_schema_lower(base), base.name or "")
    join_cols: set[str] = set()
    for j in joins:
        if isinstance(j.this, exp.Table):
            join_cols |= _known_columns_for_table(_table_schema_lower(j.this), j.this.name or "")
    outer_cols: list[exp.Column] = []
    if stmt.args.get("where"):
        outer_cols.extend(_iter_outer_unqualified_columns(stmt.args["where"].this))
    for assign in stmt.expressions:
        if isinstance(assign, exp.EQ) and assign.expression is not None:
            outer_cols.extend(_iter_outer_unqualified_columns(assign.expression))
    for col in outer_cols:
        cname = col.name.lower()
        if cname in base_cols and cname in join_cols:
            return "UPDATE-OUTER-JOIN"
        if not base_cols and cname not in join_cols:
            return "UPDATE-OUTER-JOIN"
    return None


def _update_alias_outer_join(stmt: exp.Update) -> bool:
    """Backward-compatible boolean predicate wrapping `_update_from_gap_kind`."""
    return _update_from_gap_kind(stmt) is not None


def _left_joins_only(joins: list) -> bool:
    """True when every outer join is a plain LEFT [OUTER] join (inner joins may sit beside them)."""
    for j in joins:
        side = (j.side or "").upper()
        if side in ("RIGHT", "FULL"):
            return False
        if (j.kind or "").upper() == "OUTER" and side != "LEFT":
            return False
    return True


def _wrap_for_and(expr: exp.Expression) -> exp.Expression:
    """Parenthesize any top-level OR/XOR predicate before combining with AND so relocating
    JOIN ON predicates into WHERE never alters operator precedence."""
    if isinstance(expr, (exp.Or, exp.Xor)):
        return exp.Paren(this=expr)
    return expr


def _combine_and_clauses(clauses: list[exp.Expression]) -> exp.Expression:
    """Combine one or more predicates with AND, parenthesizing any OR/XOR operand."""
    if len(clauses) == 1:
        return clauses[0]
    combined = _wrap_for_and(clauses[0])
    for c in clauses[1:]:
        combined = exp.And(this=combined, expression=_wrap_for_and(c))
    return combined


def _rewrite_update_outer_join(node: exp.Expression) -> exp.Expression:
    """SS `UPDATE a SET a.c = … FROM T AS a LEFT JOIN o ON j WHERE w`
    → PG `UPDATE T AS a SET c = … FROM T AS a_mj LEFT JOIN o ON j' WHERE a.tableoid = a_mj.tableoid AND a.ctid = a_mj.ctid AND (w)`.

    PostgreSQL cannot name the target in FROM, and a join ON clause in FROM cannot reference the
    target. Joining a second copy of the target and pinning it to the updated row by `(tableoid, ctid)`
    keeps both outer-join semantics and partitioned-table safety (#6538 item 2). References to the
    target alias inside copied joins are rewritten using lexical-scope-aware traversal so shadowed
    nested aliases are never corrupted, and unqualified target-table columns in WHERE / SET RHS are
    qualified before introducing the second copy of the target."""
    if not isinstance(node, exp.Update):
        return node
    frm = node.args.get(_UPDATE_FROM_KEY)
    tgt = node.this
    if not frm or not isinstance(frm.this, exp.Table) or not isinstance(tgt, exp.Table):
        return node
    base = frm.this
    joins = _extract_dml_joins(node, base)
    if any(not _is_supported_dml_source(j.this) for j in joins):
        return node
    kind, _idx, _matched = _resolve_dml_target(tgt, base, joins)
    if kind != "base" or not joins:
        return node
    if not any(_is_outer_join(j) for j in joins) or not _left_joins_only(joins):
        return node
    target_ref = base.alias or base.name
    if not target_ref:
        return node
    target_ref_low = target_ref.lower()
    self_alias = _choose_unique_self_alias(target_ref, node)

    # Qualify outer-scope unqualified target-table columns in WHERE and SET RHS BEFORE introducing
    # the second copy of `base` so PostgreSQL never rejects them as ambiguous.
    base_cols = _known_columns_for_table(_table_schema_lower(base), base.name or "")
    if base_cols:
        if node.args.get("where"):
            for col in _iter_outer_unqualified_columns(node.args["where"].this):
                if col.name.lower() in base_cols:
                    col.set("table", exp.to_identifier(target_ref))
        for assign in node.expressions:
            if isinstance(assign, exp.EQ) and assign.expression is not None:
                for col in _iter_outer_unqualified_columns(assign.expression):
                    if col.name.lower() in base_cols:
                        col.set("table", exp.to_identifier(target_ref))

    new_target = base.copy()
    new_target.set("joins", None)
    _preserve_target_schema(new_target, tgt)
    node.set("this", new_target)
    node.set("joins", None)
    copy_src = base.copy()
    copy_src.set("joins", None)
    _preserve_target_schema(copy_src, tgt)
    copy_src.set("alias", exp.TableAlias(this=exp.to_identifier(self_alias)))
    new_joins = []
    base_schema_for_rewrite = None if base.alias else _table_schema_lower(base)
    for j in joins:
        jc = j.copy()
        _rewrite_alias_respecting_shadowing(
            jc,
            target_ref_low,
            self_alias,
            old_schema_low=base_schema_for_rewrite,
        )
        new_joins.append(jc)
    copy_src.set("joins", new_joins)
    node.set(_UPDATE_FROM_KEY, exp.From(this=copy_src))
    pin_tableoid = exp.EQ(
        this=exp.column("tableoid", table=target_ref),
        expression=exp.column("tableoid", table=self_alias),
    )
    pin_ctid = exp.EQ(
        this=exp.column("ctid", table=target_ref),
        expression=exp.column("ctid", table=self_alias),
    )
    existing = node.args["where"].this if node.args.get("where") else None
    pin_clauses: list[exp.Expression] = [pin_tableoid, pin_ctid]
    if existing is not None:
        pin_clauses.append(existing)
    node.set("where", exp.Where(this=_combine_and_clauses(pin_clauses)))
    _strip_update_set_target_qualifier(node, {n.lower() for n in (base.alias, base.name, tgt.name) if n})
    return node


def _strip_update_set_target_qualifier(node: exp.Update, target_names: set[str]) -> None:
    """PostgreSQL forbids qualifying SET target columns (`SET alias.col = ...`)."""
    for assign in node.expressions:
        lhs = assign.this if isinstance(assign, exp.EQ) else None
        if isinstance(lhs, exp.Column) and lhs.table and lhs.table.lower() in target_names:
            lhs.set("table", None)


def _rewrite_update_from_alias(node: exp.Expression) -> exp.Expression:
    """SS `UPDATE target SET target.c = … FROM <BaseTableOrSubquery> [JOIN Other o ON j] WHERE w`
    → PG `UPDATE Target [AS alias] SET c = … [FROM Other o] WHERE (j) AND (w)`.
    Uses strict `_resolve_dml_target` matching (exposed aliases and schema-qualified physical
    identities), handles derived-table FROM roots (C1), joinless self-aliased, unaliased self-FROM
    (`UPDATE B FROM B JOIN I`), and inner-joined target forms, preserves original target schema (H9),
    and strips target qualifiers from SET LHS.
    INNER joins only — outer joins and APPLY are routed to `_rewrite_update_outer_join` or unhandled upstream."""
    if not isinstance(node, exp.Update):
        return node
    tgt = node.this
    frm = node.args.get(_UPDATE_FROM_KEY)
    if not frm or not _is_supported_dml_source(frm.this) or not isinstance(tgt, exp.Table):
        if isinstance(tgt, exp.Table):
            qual_names = {n.lower() for n in (tgt.name, tgt.alias) if n}
            _strip_update_set_target_qualifier(node, qual_names)
        return node
    base = frm.this
    joins = _extract_dml_joins(node, base)
    kind, matched_idx, matched_tbl = _resolve_dml_target(tgt, base, joins)
    if kind in ("none", "ambiguous"):
        qual_names = {n.lower() for n in (tgt.name, tgt.alias) if n}
        _strip_update_set_target_qualifier(node, qual_names)
        return node
    if any(_is_outer_join(j) for j in joins) or any(not _is_supported_dml_source(j.this) for j in joins):
        return node  # outer joins and APPLY are handled by `_rewrite_update_outer_join` or rejected upstream

    if kind == "join" and matched_tbl is not None:
        new_target = matched_tbl.copy()
        new_target.set("joins", None)
        _preserve_target_schema(new_target, tgt)
        node.set("this", new_target)
        node.set("joins", None)
        conds = [j.args["on"].copy() for j in joins if j.args.get("on")]
        base_clean = base.copy()
        base_clean.set("joins", None)
        other_joins = [j for idx, j in enumerate(joins) if idx != matched_idx]
        if other_joins:
            base_clean = _as_joinable_dml_source(base_clean)
            extra = []
            for j in other_joins:
                jc = j.copy()
                jc.set("on", None)
                jc.set("side", None)
                jc.set("kind", "CROSS")
                extra.append(jc)
            base_clean.set("joins", extra)
        node.set(_UPDATE_FROM_KEY, exp.From(this=base_clean))
        existing = node.args["where"].this if node.args.get("where") else None
        clauses = conds + ([existing] if existing is not None else [])
        if clauses:
            node.set("where", exp.Where(this=_combine_and_clauses(clauses)))
        _strip_update_set_target_qualifier(
            node, {n.lower() for n in (matched_tbl.alias, matched_tbl.name, tgt.name) if n}
        )
        return node

    # kind == "base" (guaranteed `isinstance(base, exp.Table)`)
    if not joins:
        # Joinless self-FROM UPDATE: `UPDATE bb SET bb.Flag = 1 FROM B bb WHERE ...`
        # or `UPDATE B SET B.Flag = 1 FROM B WHERE ...`
        new_target = base.copy()
        new_target.set("joins", None)
        _preserve_target_schema(new_target, tgt)
        node.set("this", new_target)
        node.set("joins", None)
        node.set(_UPDATE_FROM_KEY, None)
        _strip_update_set_target_qualifier(node, {n.lower() for n in (base.alias, base.name, tgt.name) if n})
        return node
    # target ← the real FROM base table (alias preserved), stripped of its joins
    new_target = base.copy()
    new_target.set("joins", None)
    _preserve_target_schema(new_target, tgt)
    node.set("this", new_target)
    node.set("joins", None)
    # ALL join ON conditions → WHERE; the joined tables become the new FROM. The
    # extra joins keep only their table source (CROSS JOIN) so their predicate isn't
    # duplicated between FROM and WHERE — WHERE alone carries it (inner semantics).
    conds = [j.args["on"].copy() for j in joins if j.args.get("on")]
    first = joins[0].this.copy()
    if len(joins) > 1:
        first = _as_joinable_dml_source(first)
        extra = []
        for j in joins[1:]:
            jc = j.copy()
            jc.set("on", None)
            jc.set("side", None)
            jc.set("kind", "CROSS")
            extra.append(jc)
        first.set("joins", extra)
    node.set(_UPDATE_FROM_KEY, exp.From(this=first))
    existing = node.args["where"].this if node.args.get("where") else None
    clauses = conds + ([existing] if existing is not None else [])
    if clauses:
        node.set("where", exp.Where(this=_combine_and_clauses(clauses)))
    # strip the target-alias qualifier from SET LHS (PG: SET col = …, not alias.col = …)
    _strip_update_set_target_qualifier(node, {n.lower() for n in (base.alias, base.name, tgt.name) if n})
    return node


def _delete_join_gap_kind(stmt: exp.Delete) -> str | None:
    """Classify T-SQL joined/aliased `DELETE target FROM <BaseTableOrSubquery> JOIN ...` shapes
    that cannot be safely translated to PG `DELETE FROM T AS alias USING ... WHERE ...` (e.g. outer
    joins, ambiguous targets, APPLY, or multi-table deletes). Shares `_resolve_dml_target` with rewriting."""
    tables = stmt.args.get("tables") or []
    if not tables:
        return None
    if len(tables) != 1 or not isinstance(tables[0], exp.Table) or not _is_supported_dml_source(stmt.this):
        return "DELETE-JOIN"
    base = stmt.this
    joins = _extract_dml_joins(stmt, base)
    if any(_is_outer_join(j) for j in joins):
        return "DELETE-OUTER-JOIN"
    # Every joined source must be a Table or derived Subquery representable in PostgreSQL USING.
    if any(not _is_supported_dml_source(j.this) for j in joins):
        return "DELETE-JOIN"
    kind, _idx, _matched = _resolve_dml_target(tables[0], base, joins)
    if kind in ("base", "join"):
        return None
    return "DELETE-JOIN"


def _rewrite_delete_from_join(node: exp.Expression) -> exp.Expression:
    """SS `DELETE target FROM <BaseTableOrSubquery> [INNER] JOIN I i ON j WHERE w`
    → PG `DELETE FROM "B" AS "b" USING "I" AS "i" WHERE (j) AND (w)`.
    Uses strict `_resolve_dml_target` resolution (exposed aliases & schema-qualified identities)
    and supports derived-table FROM roots (C1) while preserving original target schema (H9)."""
    if not isinstance(node, exp.Delete):
        return node
    tables = node.args.get("tables") or []
    if len(tables) != 1 or not isinstance(tables[0], exp.Table) or not _is_supported_dml_source(node.this):
        return node
    tgt = tables[0]
    base = node.this
    joins = _extract_dml_joins(node, base)
    if any(_is_outer_join(j) for j in joins):
        return node
    if any(not _is_supported_dml_source(j.this) for j in joins):
        return node
    kind, matched_idx, matched_tbl = _resolve_dml_target(tgt, base, joins)
    if kind not in ("base", "join") or matched_tbl is None:
        return node

    conds = [j.args["on"].copy() for j in joins if j.args.get("on")]
    if kind == "base":
        new_target = base.copy()
        new_target.set("joins", None)
        _preserve_target_schema(new_target, tgt)
        using_items = [j.this.copy() for j in joins]
    else:
        new_target = matched_tbl.copy()
        new_target.set("joins", None)
        _preserve_target_schema(new_target, tgt)
        base_clean = base.copy()
        base_clean.set("joins", None)
        using_items = [base_clean] + [
            j.this.copy() for idx, j in enumerate(joins) if idx != matched_idx
        ]

    node.set("this", new_target)
    node.set("tables", None)
    node.set("joins", None)
    if using_items:
        for item in using_items:
            if isinstance(item, (exp.Table, exp.Subquery, exp.Values)):
                item.set("joins", None)
        if _DELETE_USING_LIST:
            node.set("using", using_items)
        else:
            # sqlglot 27.x stores `Delete.args["using"]` as a single Expression whose extra
            # comma-separated USING sources live in `first.args["joins"]`.
            first_using = using_items[0]
            if len(using_items) > 1:
                first_using = _as_joinable_dml_source(first_using)
                first_using.set("joins", [exp.Join(this=u) for u in using_items[1:]])
            node.set("using", first_using)
    else:
        node.set("using", None)

    existing = node.args["where"].this if node.args.get("where") else None
    clauses = conds + ([existing] if existing is not None else [])
    if clauses:
        node.set("where", exp.Where(this=_combine_and_clauses(clauses)))
    return node


# Cross-statement schema-aware column-type registries, keyed (schema_lower, table_lower, column_lower),
# where `schema_lower` is `""` for unqualified declarations or legacy 2-tuple extra entries.
# `_NUMERIC_COLS` is the subset of `_NON_BIT_COLS` known to be numeric (INT/BIGINT/DECIMAL/etc.)
# so text/other columns (NVARCHAR, UUID, DATE) are never coerced with `<> 0`.
_BIT_COLS: set[tuple[str, str, str]] = set()
_NON_BIT_COLS: set[tuple[str, str, str]] = set()
_NUMERIC_COLS: set[tuple[str, str, str]] = set()
# Schema-qualified fallback core boolean columns seeded from MJ_CORE_BIT_COLS_FILE (M30).
# Kept separate from explicit `_BIT_COLS` so unqualified references under a non-core
# `_DEFAULT_SCHEMA` (e.g. OpenApp `schema='app'`, `core_schema='__mj'`) never bleed core types.
_CORE_BIT_COLS: set[tuple[str, str, str]] = set()
# Ordered original-case table columns `(canonical_schema, table_lower) -> [col_name, ...]`
# tracked from in-file DDL and optional `MJ_EXTRA_TABLE_COLS_FILE` for M17/M20 star expansion.
_TABLE_COLS_ORDER: dict[tuple[str, str], list[str]] = {}
_DEFAULT_SCHEMA: str = ""
_DEFAULT_SCHEMA_RAW: str = ""
_CORE_SCHEMA: str = ""
_CORE_SCHEMA_RAW: str = ""
_INCREMENTAL_SCHEMA_MODE: bool = False


def _normalize_schema_alias_raw(raw: str | None) -> str:
    """Normalize an explicit default/core schema name preserving original case, returning `""`
    when blank or still a templating placeholder."""
    s = (raw or "").strip().strip('[]"')
    if not s or s.lower() in (
        FLYWAY_MACRO.lower(),
        FLYWAY_SENTINEL.lower(),
        MJ_SCHEMA_MACRO.lower(),
        MJ_SCHEMA_SENTINEL.lower(),
    ):
        return ""
    return s


def _normalize_schema_alias(raw: str | None) -> str:
    """Normalize an explicit default/core schema name passed via env (`MJ_DEFAULT_SCHEMA`,
    `MJ_CORE_SCHEMA`), returning `""` when blank or still a templating placeholder."""
    return _normalize_schema_alias_raw(raw).lower()


def _canonical_schema(schema: str | None) -> str:
    """H11 + C1: Canonicalize physical schema names and Flyway/core sentinels consistently across
    collection, lookup, ALTER, DROP, and DML target resolution."""
    s = (schema or "").strip().strip('[]"').lower()
    if not s:
        return ""
    if s in (FLYWAY_SENTINEL.lower(), FLYWAY_MACRO.lower()):
        return _DEFAULT_SCHEMA if _DEFAULT_SCHEMA else FLYWAY_SENTINEL.lower()
    if s in (MJ_SCHEMA_SENTINEL.lower(), MJ_SCHEMA_MACRO.lower()):
        return _CORE_SCHEMA if _CORE_SCHEMA else MJ_SCHEMA_SENTINEL.lower()
    return s

_NUMERIC_DATA_TYPES = tuple(
    t for t in (
        getattr(exp.DataType.Type, name, None)
        for name in (
            "INT", "INTEGER", "BIGINT", "SMALLINT", "TINYINT", "UTINYINT",
            "USMALLINT", "UINT", "UBIGINT", "INT128", "UINT128",
            "DECIMAL", "NUMERIC", "FLOAT", "DOUBLE", "MONEY", "SMALLMONEY",
        )
    )
    if t is not None
)
_NUMERIC_TYPE_NAMES = {
    "INT", "INTEGER", "INT2", "INT4", "INT8", "BIGINT", "SMALLINT", "TINYINT",
    "DECIMAL", "DEC", "NUMERIC", "FLOAT", "REAL", "DOUBLE", "MONEY", "SMALLMONEY",
}


def _classify_dtype_ast(dtype: exp.DataType) -> str:
    """Classify a sqlglot `exp.DataType` into `'bit' | 'numeric' | 'non_bit'`."""
    if dtype.this in (exp.DataType.Type.BIT, exp.DataType.Type.BOOLEAN):
        return "bit"
    if dtype.this in _NUMERIC_DATA_TYPES:
        return "numeric"
    return "non_bit"


def _classify_dtype_text(raw_type_token: str) -> str:
    """Classify a raw T-SQL/PG type token (including bracketed `[bit]` or `[int]`) into `'bit' | 'numeric' | 'non_bit'`."""
    base = raw_type_token.strip().split("(")[0].strip('[]"').upper()
    if base in ("BIT", "BOOLEAN", "BOOL"):
        return "bit"
    if base in _NUMERIC_TYPE_NAMES:
        return "numeric"
    return "non_bit"


def _strip_all_sql_comments(sql: str) -> str:
    """Replace `--` line comments and nested `/* ... */` block comments with single spaces while
    preserving single-quoted string literals, so fallback DDL regexes handle mid-statement comments
    such as `ALTER /* ok */ TABLE dbo.T ALTER COLUMN f [bit] NOT NULL`."""
    out: list[str] = []
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        nxt = sql[i + 1] if i + 1 < n else ""
        if ch == "'":
            start = i
            i += 1
            while i < n:
                if sql[i] == "'":
                    if i + 1 < n and sql[i + 1] == "'":
                        i += 2
                    else:
                        i += 1
                        break
                else:
                    i += 1
            out.append(sql[start:i])
            continue
        if ch == "-" and nxt == "-":
            out.append(" ")
            i += 2
            while i < n and sql[i] != "\n":
                i += 1
            continue
        if ch == "/" and nxt == "*":
            out.append(" ")
            i += 2
            depth = 1
            while i < n and depth > 0:
                if sql[i] == "/" and i + 1 < n and sql[i + 1] == "*":
                    depth += 1
                    i += 2
                elif sql[i] == "*" and i + 1 < n and sql[i + 1] == "/":
                    depth -= 1
                    i += 2
                else:
                    i += 1
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def _table_schema_lower(tbl: exp.Table) -> str:
    """Canonicalized lower-cased schema qualifier of an `exp.Table`, or `""` when unqualified."""
    return _canonical_schema(tbl.db or "")


def _table_ref_of(stmt: exp.Expression) -> tuple[str, str] | None:
    """Lower-cased `(schema, table)` targeted by a CREATE/ALTER/UPDATE/DELETE/DROP statement."""
    if isinstance(stmt, exp.Create):
        t = stmt.this.find(exp.Table) if stmt.this else None
    elif isinstance(stmt, (exp.Alter, exp.Update, exp.Delete, exp.Drop)):
        t = stmt.this if isinstance(stmt.this, exp.Table) else stmt.find(exp.Table)
    else:
        t = None
    if isinstance(t, exp.Table) and t.name:
        return (_table_schema_lower(t), t.name.lower())
    return None


def _table_name_of(stmt: exp.Expression) -> str | None:
    """Lower-cased name of the table a CREATE/ALTER/UPDATE/DELETE statement targets, if any."""
    ref = _table_ref_of(stmt)
    return ref[1] if ref is not None else None


def _col_type_kind(schema: str, table: str, col: str) -> str | None:
    """Schema-aware 4-state column type lookup:
    - `"bool"`    → definitely BIT/BOOLEAN
    - `"numeric"` → definitely numeric non-BIT (INT/BIGINT/DECIMAL/etc.)
    - `"other"`   → definitely non-BIT, non-numeric (NVARCHAR/TEXT/DATE/UUID/etc.)
    - `None`      → unknown

    Canonicalizes Flyway/core schema sentinels to active physical schemas (H11) while preventing
    cross-schema collisions (`a.T.Flag BIT` vs `c.T.Flag INT`) and staying compatible with
    unqualified references (`SELECT * FROM B`) and legacy 2-tuple wildcard entries `("", table, col)`."""
    s = _canonical_schema(schema)
    t = (table or "").lower()
    c = (col or "").lower()
    if not t or not c:
        return None
    if s:
        if (s, t, c) in _BIT_COLS:
            return "bool"
        if (s, t, c) in _NUMERIC_COLS:
            return "numeric"
        if (s, t, c) in _NON_BIT_COLS:
            return "other"
        if (s, t, c) in _CORE_BIT_COLS:
            return "bool"
        in_wild_bit = ("", t, c) in _BIT_COLS
        in_wild_num = ("", t, c) in _NUMERIC_COLS
        in_wild_non_bit = ("", t, c) in _NON_BIT_COLS
        if in_wild_bit and not in_wild_non_bit:
            return "bool"
        if in_wild_num and not in_wild_bit:
            return "numeric"
        if in_wild_non_bit and not in_wild_bit:
            return "other"
        return None

    if ("", t, c) in _BIT_COLS and ("", t, c) not in _NON_BIT_COLS:
        return "bool"
    if ("", t, c) in _NUMERIC_COLS and ("", t, c) not in _BIT_COLS:
        return "numeric"
    if ("", t, c) in _NON_BIT_COLS and ("", t, c) not in _BIT_COLS:
        return "other"
    bit_schemas = {sch for (sch, tbl, coln) in _BIT_COLS if tbl == t and coln == c}
    # Include fallback core boolean columns ONLY when unqualified queries actually target the core
    # schema (i.e. `_DEFAULT_SCHEMA` is unset or equals `_CORE_SCHEMA`). Never bleed `__mj.Entity`
    # into an unqualified OpenApp `app.Entity` table.
    if _CORE_BIT_COLS and (not _DEFAULT_SCHEMA or _DEFAULT_SCHEMA == _CORE_SCHEMA):
        bit_schemas |= {sch for (sch, tbl, coln) in _CORE_BIT_COLS if tbl == t and coln == c}
    num_schemas = {sch for (sch, tbl, coln) in _NUMERIC_COLS if tbl == t and coln == c}
    non_bit_schemas = {sch for (sch, tbl, coln) in _NON_BIT_COLS if tbl == t and coln == c}
    if bit_schemas and not non_bit_schemas:
        return "bool"
    if non_bit_schemas and not bit_schemas:
        return "numeric" if (num_schemas and num_schemas == non_bit_schemas) else "other"
    if bit_schemas and non_bit_schemas:
        preferred_order = [p for p in (_DEFAULT_SCHEMA, FLYWAY_SENTINEL.lower(), "dbo") if p]
        for preferred in preferred_order:
            if preferred in bit_schemas and preferred not in non_bit_schemas:
                return "bool"
            if preferred in non_bit_schemas and preferred not in bit_schemas:
                return "numeric" if preferred in num_schemas else "other"
    return None


def _col_bool_status(schema: str, table: str, col: str) -> bool | None:
    """Schema-aware tri-state column type lookup wrapping `_col_type_kind`."""
    kind = _col_type_kind(schema, table, col)
    if kind == "bool":
        return True
    if kind in ("numeric", "other"):
        return False
    return None


def _parse_table_ref_parts(raw_tbl: str) -> tuple[str, str]:
    """Parse `[schema].[Table]` or `Table` into canonicalized lowercased `(schema, table)`."""
    toks = _IDENT_TOKEN.findall(raw_tbl)
    if not toks:
        return ("", "")
    tname = toks[-1].strip('[]"').lower()
    sname = _canonical_schema(toks[-2]) if len(toks) >= 2 else ""
    return (sname, tname)


_DDL_TABLE_REF_RE = r"(?:\[[^\]]+\]|\"[^\"]+\"|[^\s.,;]+)(?:\s*\.\s*(?:\[[^\]]+\]|\"[^\"]+\"|[^\s.,;]+))*"
_CREATE_TABLE_FALLBACK = _re.compile(
    r"^\s*CREATE\s+TABLE\s+(?P<tbl>" + _DDL_TABLE_REF_RE + r")\b",
    _re.IGNORECASE,
)
_ALTER_ADD_COL_FALLBACK = _re.compile(
    r"^\s*ALTER\s+TABLE\s+(?P<tbl>" + _DDL_TABLE_REF_RE + r")\s+ADD\s+(?P<rest>.+?)\s*(?:;\s*)?$",
    _re.IGNORECASE | _re.DOTALL,
)
_ALTER_DROP_COL_FALLBACK = _re.compile(
    r"^\s*ALTER\s+TABLE\s+(?P<tbl>" + _DDL_TABLE_REF_RE + r")\s+DROP\s+COLUMN\s+(?P<cols>.+?)\s*(?:;\s*)?$",
    _re.IGNORECASE | _re.DOTALL,
)
_DROP_TABLE_FALLBACK = _re.compile(
    r"^\s*DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?P<tbls>.+?)\s*(?:;\s*)?$",
    _re.IGNORECASE | _re.DOTALL,
)
_WITH_VALUES_RE = _re.compile(r"\bWITH\s+VALUES\b", _re.IGNORECASE)
_IF_DDL_GUARD_HEAD = _re.compile(
    r"\bIF\s+(?:OBJECT_ID|COL_LENGTH)\s*\(",
    _re.IGNORECASE,
)


class _IfDdlGuardMatch:
    __slots__ = ("_start", "_end", "body")

    def __init__(self, start: int, end: int, body: str):
        self._start, self._end, self.body = start, end, body

    def start(self) -> int:
        return self._start

    def end(self) -> int:
        return self._end


def _find_if_object_id_ddl_block(
    text: str,
    pos: int = 0,
    masked: list[tuple[int, int]] | None = None,
) -> _IfDdlGuardMatch | None:
    """M27: Find the next `IF OBJECT_ID(...) IS [NOT] NULL [BEGIN ... END | <stmt>]` or
    `IF COL_LENGTH(...) IS [NOT] NULL [BEGIN ... END | <stmt>]` block for column-timeline delta
    extraction, reusing precomputed lexical `masked` spans (M28)."""
    spans = masked if masked is not None else _atom_masked_spans(text)
    n = len(text)
    for head in _IF_DDL_GUARD_HEAD.finditer(text, pos):
        if _pos_in_spans(head.start(), spans):
            continue
        cond_close = _match_paren(text, head.end() - 1)
        if cond_close < 0:
            continue
        # Advance past `IS [NOT] NULL` (and any trailing comments/whitespace).
        i = cond_close
        m_null = _re.match(r"\s*IS\s+(?:NOT\s+)?NULL\b", text[i:], _re.IGNORECASE)
        if not m_null:
            continue
        i += m_null.end()
        while i < n:
            if text[i].isspace():
                i += 1
                continue
            j = _scan_atom(text, i)
            if j != i and text[i] in ("-", "/"):
                i = j
                continue
            break
        m_word = _WORD.match(text, i)
        if m_word and m_word.group(0).upper() == "BEGIN":
            body_end, block_end = _match_block_end(text, m_word.end())
            if body_end < 0:
                continue
            return _IfDdlGuardMatch(head.start(), block_end, text[m_word.end():body_end])
        if not m_word or m_word.group(0).upper() in ("ELSE", "END"):
            continue
        stmt_end, _is_if_else = _scan_block_less_body(text, i)
        if stmt_end <= i:
            continue
        return _IfDdlGuardMatch(head.start(), stmt_end, text[i:stmt_end])
    return None


_ROUTINE_DEF_FOR_DELTAS = _re.compile(
    r"(?:CREATE(?:\s+OR\s+ALTER)?|ALTER)\s+(?P<kind>PROC(?:EDURE)?|FUNCTION|TRIGGER)\b",
    _re.IGNORECASE,
)


def _find_routine_def_for_deltas(
    text: str,
    pos: int = 0,
    masked: list[tuple[int, int]] | None = None,
) -> _RoutineMatch | None:
    """M19: Locate the next `CREATE [OR ALTER] / ALTER PROCEDURE|PROC|FUNCTION|TRIGGER` definition
    within a single GO batch so DDL statements inside stored-routine bodies (including `IF COL_LENGTH`
    / `IF OBJECT_ID` guarded `DROP COLUMN` / `DROP TABLE`) never mutate migration schema state."""
    spans = masked if masked is not None else _atom_masked_spans(text)
    for m in _ROUTINE_DEF_FOR_DELTAS.finditer(text, pos):
        start = m.start()
        if _pos_in_spans(start, spans):
            continue
        if start > 0 and (text[start - 1].isalnum() or text[start - 1] == "_"):
            continue
        end = _routine_body_end(text, m.end())
        kind = m.group("kind").upper()
        kind = "PROCEDURE" if kind == "PROC" else kind
        return _RoutineMatch(start, end, kind, "")
    return None


def _extract_deltas_from_sql_chunk(
    sql_chunk: str,
    out: list[tuple[str, str, str, str]],
    meta: dict[str, bool] | None = None,
    orig_out: list[tuple[str, str, str, str]] | None = None,
) -> None:
    """Append ordered `(op, table, col, schema)` deltas from a single SQL chunk (plain SQL or
    unwrapped IF...BEGIN...END body). Splits on GO batch boundaries so block-less routine bodies
    never absorb subsequent batches, excludes routine-definition spans before unwrapping guarded
    DDL (M19), precomputes lexical spans ONCE per batch (M28), and unwraps both `IF [NOT] EXISTS`
    and `IF OBJECT_ID/COL_LENGTH IS [NOT] NULL` DDL guards (M27)."""
    protected_all = _protect_schema_macros(sql_chunk)
    for batch in _GO_SPLIT.split(protected_all):
        if not batch.strip():
            continue
        masked = _atom_masked_spans(batch)
        pos = 0
        cache: dict[str, object] = {}
        while pos < len(batch):
            m_rtn = _next_match(
                cache, "rtn", lambda t, p: _find_routine_def_for_deltas(t, p, masked=masked), batch, pos
            )
            m_ife = _next_match(
                cache, "ife", lambda t, p: _find_if_exists_begin(t, p, masked=masked), batch, pos
            )
            m_ifo = _next_match(
                cache, "ifo", lambda t, p: _find_if_object_id_ddl_block(t, p, masked=masked), batch, pos
            )
            nxt = min(
                [m for m in (m_rtn, m_ife, m_ifo) if m is not None],
                key=lambda m: m.start(),
                default=None,
            )
            if nxt is None:
                rest = batch[pos:]
                if rest.strip():
                    _extract_deltas_from_plain(rest, out, meta, orig_out)
                break
            gap = batch[pos:nxt.start()]
            if gap.strip():
                _extract_deltas_from_plain(gap, out, meta, orig_out)
            if nxt is m_rtn:
                # Routine definitions declare code, they do not execute DDL at CREATE/ALTER time.
                pos = nxt.end()
                continue
            body = nxt.group("body") if nxt is m_ife else nxt.body
            _extract_deltas_from_sql_chunk(body, out, meta, orig_out)
            pos = nxt.end()


def _extract_deltas_from_plain(
    protected_sql: str,
    out: list[tuple[str, str, str, str]],
    meta: dict[str, bool] | None = None,
    orig_out: list[tuple[str, str, str, str]] | None = None,
) -> None:
    """Extract ordered DDL column-type deltas from plain (macro-protected) T-SQL."""
    def emit_delta(op: str, tname: str, cname_orig: str, sname: str) -> None:
        cs = _canonical_schema(sname)
        out.append((op, tname, cname_orig.lower(), cs))
        if orig_out is not None:
            orig_out.append((op, tname, cname_orig, cs))

    for batch in _GO_SPLIT.split(protected_sql):
        if not batch.strip():
            continue
        cleaned_batch = _WITH_VALUES_RE.sub("", batch)
        for st, raw in _parse_resilient(cleaned_batch):
            raw_text = raw or (st.sql(dialect="tsql") if st is not None else "")
            raw_clean = _strip_all_sql_comments(raw_text).strip()
            if st is None or isinstance(st, exp.Command):
                m_ac = _ALTER_COLUMN.match(raw_clean)
                if m_ac:
                    sname, tname = _parse_table_ref_parts(m_ac.group("tbl"))
                    cname_orig = m_ac.group("col").strip('[]"')
                    dtype_head = m_ac.group("rest").strip().split()[0] if m_ac.group("rest").strip() else ""
                    if tname and cname_orig and dtype_head:
                        op = _classify_dtype_text(dtype_head)
                        emit_delta(op, tname, cname_orig, sname)
                        if meta is not None:
                            meta["has_alter_column"] = True
                    continue
                m_dt = _DROP_TABLE_FALLBACK.match(raw_clean)
                if m_dt:
                    for piece in m_dt.group("tbls").split(","):
                        piece = _re.sub(r"\b(?:CASCADE|RESTRICT)\b.*$", "", piece, flags=_re.IGNORECASE).strip()
                        sname, tname = _parse_table_ref_parts(piece)
                        if tname:
                            emit_delta("drop_table", tname, "", sname)
                    continue
                m_dc = _ALTER_DROP_COL_FALLBACK.match(raw_clean)
                if m_dc:
                    sname, tname = _parse_table_ref_parts(m_dc.group("tbl"))
                    for piece in m_dc.group("cols").split(","):
                        p = _re.sub(r"^\s*IF\s+EXISTS\s+", "", piece, flags=_re.IGNORECASE).strip()
                        m_col_tok = _re.match(r"^(?:\[([^\]]+)\]|\"([^\"]+)\"|(\w+))", p)
                        if m_col_tok:
                            cname_orig = m_col_tok.group(1) or m_col_tok.group(2) or m_col_tok.group(3)
                            if tname and cname_orig:
                                emit_delta("drop_col", tname, cname_orig, sname)
                    continue
                m_add = _ALTER_ADD_COL_FALLBACK.match(raw_clean)
                if m_add:
                    sname, tname = _parse_table_ref_parts(m_add.group("tbl"))
                    rest = m_add.group("rest").strip()
                    if tname and not _re.match(r"^(?:CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK|DEFAULT)\b", rest, _re.IGNORECASE):
                        m_col = _re.match(
                            r"^(?:\[([^\]]+)\]|\"([^\"]+)\"|(\w+))\s+(?:\[([^\]]+)\]|\"([^\"]+)\"|([A-Za-z_]\w*))",
                            rest,
                        )
                        if m_col:
                            cname_orig = m_col.group(1) or m_col.group(2) or m_col.group(3)
                            dtype_tok = m_col.group(4) or m_col.group(5) or m_col.group(6)
                            if dtype_tok.upper() != "AS":
                                op = _classify_dtype_text(dtype_tok)
                                emit_delta(op, tname, cname_orig, sname)
                        # Fallback ALTER TABLE ... ADD could not be fully parsed by sqlglot, so
                        # additional or computed columns may be missing — drop ordered columns so
                        # `SELECT *` never expands with missing columns.
                        emit_delta("invalidate_table_order", tname, "", sname)
                    continue
                m_ct = _CREATE_TABLE_FALLBACK.match(raw_clean)
                if m_ct:
                    sname, tname = _parse_table_ref_parts(m_ct.group("tbl"))
                    if tname:
                        emit_delta("invalidate_table_order", tname, "", sname)
                continue

            if isinstance(st, exp.Drop) and (st.args.get("kind") or "").upper() == "TABLE":
                for dt in _drop_targets(st):
                    if isinstance(dt, exp.Table) and dt.name:
                        emit_delta("drop_table", dt.name.lower(), "", _table_schema_lower(dt))
                continue

            if isinstance(st, exp.Create) and (st.args.get("kind") or "").upper() == "TABLE":
                ref = _table_ref_of(st)
                if ref is None:
                    continue
                sname, tname = ref
                # Reset any prior ordered columns on CREATE TABLE
                if orig_out is not None:
                    orig_out.append(("create_table", tname, "", _canonical_schema(sname)))
                for cd in st.find_all(exp.ColumnDef):
                    if not cd.name:
                        continue
                    if cd.kind is None:
                        # Computed column (e.g. `B AS (A + 1)`): record in column order with
                        # unknown type so `SELECT *` never skips it or shifts later ordinals.
                        emit_delta("unknown_col", tname, cd.name, sname)
                        continue
                    op = _classify_dtype_ast(cd.kind)
                    emit_delta(op, tname, cd.name, sname)
                continue

            if isinstance(st, exp.Alter):
                ref = _table_ref_of(st)
                if ref is None:
                    continue
                sname, tname = ref
                for act in st.args.get("actions") or []:
                    if isinstance(act, exp.ColumnDef) and act.name:
                        # Skip misparsed table-level `CONSTRAINT name ...` inside multi-item ADD
                        if (
                            isinstance(act.this, exp.Identifier)
                            and act.this.name.upper() == "CONSTRAINT"
                            and act.kind is not None
                            and act.kind.this == exp.DataType.Type.USERDEFINED
                        ):
                            continue
                        if act.kind is None:
                            emit_delta("unknown_col", tname, act.name, sname)
                        else:
                            op = _classify_dtype_ast(act.kind)
                            emit_delta(op, tname, act.name, sname)
                    elif isinstance(act, exp.AlterColumn):
                        dtype = act.args.get("dtype")
                        cname_orig = act.name if act.name else ""
                        if cname_orig and isinstance(dtype, exp.DataType):
                            op = _classify_dtype_ast(dtype)
                            emit_delta(op, tname, cname_orig, sname)
                            if meta is not None:
                                meta["has_alter_column"] = True
                    elif isinstance(act, exp.Drop) and (act.args.get("kind") or "").upper() == "COLUMN":
                        drop_targets = list(act.args.get("tables") or [])
                        if act.this is not None:
                            drop_targets.insert(0, act.this)
                        for dt in drop_targets:
                            cname_orig = dt.name if getattr(dt, "name", None) else ""
                            if cname_orig:
                                emit_delta("drop_col", tname, cname_orig, sname)


def _apply_table_col_order_deltas(
    orig_deltas: list[tuple[str, str, str, str]],
    table_cols: dict[tuple[str, str], list[str]],
) -> None:
    """Update ordered original-case column lists for star expansion (M17)."""
    for op, tname, cname_orig, sname in orig_deltas:
        cs = _canonical_schema(sname)
        key = (cs, tname)
        if op == "create_table":
            table_cols[key] = []
        elif op in ("drop_table", "invalidate_table_order"):
            if cs:
                table_cols.pop(key, None)
            else:
                matching = [k for k in list(table_cols.keys()) if k[1] == tname]
                if ("", tname) in table_cols:
                    table_cols.pop(("", tname), None)
                elif _DEFAULT_SCHEMA and (_DEFAULT_SCHEMA, tname) in table_cols:
                    table_cols.pop((_DEFAULT_SCHEMA, tname), None)
                elif len(matching) == 1:
                    table_cols.pop(matching[0], None)
                elif op == "invalidate_table_order":
                    for k in matching:
                        table_cols.pop(k, None)
        elif op == "drop_col":
            c_low = cname_orig.lower()
            if key in table_cols:
                table_cols[key] = [c for c in table_cols[key] if c.lower() != c_low]
            elif not cs:
                matching = [k for k in table_cols.keys() if k[1] == tname]
                if len(matching) == 1:
                    table_cols[matching[0]] = [c for c in table_cols[matching[0]] if c.lower() != c_low]
        elif op in ("bit", "numeric", "non_bit", "unknown_col") and cname_orig:
            target_key: tuple[str, str] | None = None
            if key in table_cols:
                target_key = key
            elif not cs:
                if _DEFAULT_SCHEMA and (_DEFAULT_SCHEMA, tname) in table_cols:
                    target_key = (_DEFAULT_SCHEMA, tname)
                else:
                    matching = [k for k in table_cols.keys() if k[1] == tname]
                    if len(matching) == 1:
                        target_key = matching[0]
            elif cs == _DEFAULT_SCHEMA and ("", tname) in table_cols:
                target_key = ("", tname)
            if target_key is not None:
                cols = table_cols[target_key]
                c_low = cname_orig.lower()
                if not any(c.lower() == c_low for c in cols):
                    cols.append(cname_orig)


def _collect_schema_column_deltas_with_meta(
    sql: str,
    orig_out: list[tuple[str, str, str, str]] | None = None,
) -> tuple[list[tuple[str, str, str, str]], dict[str, bool]]:
    """Collect ordered DDL column-type deltas plus structural metadata (`has_alter_column`)."""
    out: list[tuple[str, str, str, str]] = []
    meta: dict[str, bool] = {"has_alter_column": False}
    _extract_deltas_from_sql_chunk(sql, out, meta, orig_out)
    return out, meta


def _collect_schema_column_deltas(sql: str) -> list[tuple[str, str, str, str]]:
    """Collect ordered DDL column-type deltas across the entire SQL input (including
    conditional `IF ... BEGIN ... END` / `IF OBJECT_ID(...)` blocks, `ALTER COLUMN`,
    `WITH VALUES`, and `DROP TABLE`)."""
    deltas, _meta = _collect_schema_column_deltas_with_meta(sql)
    return deltas


def _apply_column_deltas(
    deltas: list[tuple[str, str, str, str]],
    bit_cols: set[tuple[str, str, str]],
    non_bit_cols: set[tuple[str, str, str]],
    numeric_cols: set[tuple[str, str, str]] | None = None,
) -> None:
    """Apply ordered `(op, table, col, schema)` deltas in-place to `(bit_cols, non_bit_cols, numeric_cols)`."""
    for op, tname, cname, raw_sname in deltas:
        sname = _canonical_schema(raw_sname)
        if op == "drop_table":
            if sname:
                bit_cols.difference_update({k for k in bit_cols if k[0] == sname and k[1] == tname})
                non_bit_cols.difference_update({k for k in non_bit_cols if k[0] == sname and k[1] == tname})
                if numeric_cols is not None:
                    numeric_cols.difference_update({k for k in numeric_cols if k[0] == sname and k[1] == tname})
            else:
                schemas = {k[0] for k in bit_cols if k[1] == tname} | {k[0] for k in non_bit_cols if k[1] == tname}
                if "" in schemas:
                    bit_cols.difference_update({k for k in bit_cols if k[0] == "" and k[1] == tname})
                    non_bit_cols.difference_update({k for k in non_bit_cols if k[0] == "" and k[1] == tname})
                    if numeric_cols is not None:
                        numeric_cols.difference_update({k for k in numeric_cols if k[0] == "" and k[1] == tname})
                elif _DEFAULT_SCHEMA and _DEFAULT_SCHEMA in schemas:
                    bit_cols.difference_update({k for k in bit_cols if k[0] == _DEFAULT_SCHEMA and k[1] == tname})
                    non_bit_cols.difference_update({k for k in non_bit_cols if k[0] == _DEFAULT_SCHEMA and k[1] == tname})
                    if numeric_cols is not None:
                        numeric_cols.difference_update({k for k in numeric_cols if k[0] == _DEFAULT_SCHEMA and k[1] == tname})
                elif len(schemas) == 1:
                    bit_cols.difference_update({k for k in bit_cols if k[1] == tname})
                    non_bit_cols.difference_update({k for k in non_bit_cols if k[1] == tname})
                    if numeric_cols is not None:
                        numeric_cols.difference_update({k for k in numeric_cols if k[1] == tname})
        elif op == "drop_col":
            if sname:
                bit_cols.discard((sname, tname, cname))
                non_bit_cols.discard((sname, tname, cname))
                if numeric_cols is not None:
                    numeric_cols.discard((sname, tname, cname))
            else:
                schemas = {k[0] for k in bit_cols if k[1] == tname and k[2] == cname} | {
                    k[0] for k in non_bit_cols if k[1] == tname and k[2] == cname
                }
                if "" in schemas:
                    bit_cols.discard(("", tname, cname))
                    non_bit_cols.discard(("", tname, cname))
                    if numeric_cols is not None:
                        numeric_cols.discard(("", tname, cname))
                elif _DEFAULT_SCHEMA and _DEFAULT_SCHEMA in schemas:
                    bit_cols.discard((_DEFAULT_SCHEMA, tname, cname))
                    non_bit_cols.discard((_DEFAULT_SCHEMA, tname, cname))
                    if numeric_cols is not None:
                        numeric_cols.discard((_DEFAULT_SCHEMA, tname, cname))
                elif len(schemas) == 1:
                    bit_cols.difference_update({k for k in bit_cols if k[1] == tname and k[2] == cname})
                    non_bit_cols.difference_update({k for k in non_bit_cols if k[1] == tname and k[2] == cname})
                    if numeric_cols is not None:
                        numeric_cols.difference_update({k for k in numeric_cols if k[1] == tname and k[2] == cname})
        elif op == "bit":
            non_bit_cols.discard((sname, tname, cname))
            if numeric_cols is not None:
                numeric_cols.discard((sname, tname, cname))
            bit_cols.add((sname, tname, cname))
        elif op == "numeric":
            bit_cols.discard((sname, tname, cname))
            non_bit_cols.add((sname, tname, cname))
            if numeric_cols is not None:
                numeric_cols.add((sname, tname, cname))
        elif op == "non_bit":
            bit_cols.discard((sname, tname, cname))
            if numeric_cols is not None:
                numeric_cols.discard((sname, tname, cname))
            non_bit_cols.add((sname, tname, cname))
        elif op == "unknown_col":
            bit_cols.discard((sname, tname, cname))
            non_bit_cols.discard((sname, tname, cname))
            if numeric_cols is not None:
                numeric_cols.discard((sname, tname, cname))


def _collect_bit_columns(sql: str) -> set[tuple[str, str, str]]:
    """Collect final `(schema, table, column)` tuples for every BIT/BOOLEAN column
    remaining after applying all DDL declarations/alters/drops in `sql`."""
    bits: set[tuple[str, str, str]] = set()
    non_bits: set[tuple[str, str, str]] = set()
    _apply_column_deltas(_collect_schema_column_deltas(sql), bits, non_bits)
    return bits


def _iter_using_items(scope_node: exp.Expression) -> list[exp.Expression]:
    """Normalize `Delete.args["using"]` across sqlglot 27.x (single Expression) and 30.x (list or False)."""
    using = scope_node.args.get("using")
    if not using or isinstance(using, bool):
        return []
    if isinstance(using, list):
        return using
    return [using]


def _update_target_table(upd: exp.Update) -> tuple[str, str] | None:
    """Resolve the real `(schema, table)` targeted by an `exp.Update`, using the shared strict
    `_resolve_dml_target` resolver both before and after `_rewrite_update_from_alias` runs."""
    tgt = upd.this
    if not isinstance(tgt, exp.Table) or not tgt.name:
        return None
    frm = upd.args.get(_UPDATE_FROM_KEY)
    if frm is not None and _is_supported_dml_source(frm.this):
        base = frm.this
        joins = _extract_dml_joins(upd, base)
        kind, _idx, matched = _resolve_dml_target(tgt, base, joins)
        if kind in ("base", "join") and matched is not None and matched.name:
            return (_table_schema_lower(matched), matched.name.lower())
    return (_table_schema_lower(tgt), tgt.name.lower())


def _is_update_set_assignment(node: exp.Expression) -> exp.Update | None:
    """If `node` is an `exp.EQ` representing a `SET col = expr` assignment inside an `exp.Update`,
    return the owning `exp.Update`; otherwise None."""
    if isinstance(node, exp.EQ) and isinstance(node.parent, exp.Update) and node.arg_key == "expressions":
        return node.parent
    return None


def _table_alias_column_names(alias_node: exp.Expression | None) -> list[str]:
    """Return lowercased explicit column alias list from `exp.TableAlias` (e.g. `WITH C(F) AS (...)`
    or `FROM (...) AS x(F)`), or `[]` when no explicit column list is given."""
    if not isinstance(alias_node, exp.TableAlias):
        return []
    cols = alias_node.args.get("columns") or []
    return [(c.name or "").lower() for c in cols if getattr(c, "name", None)]


def _stmt_has_explicit_bool_cast(stmt: exp.Expression) -> bool:
    """True when `stmt` explicitly constructs a BIT/BOOLEAN value via `CAST`/`TRY_CAST`/`CONVERT`
    so standalone queries like `SELECT * FROM (SELECT CAST(1 AS BIT) AS Flag) x WHERE Flag = 1`
    run boolean coercion even when `_BIT_COLS` is empty."""
    for node in stmt.find_all((exp.Cast, exp.TryCast)):
        to_t = node.args.get("to")
        if isinstance(to_t, exp.DataType) and to_t.this in (exp.DataType.Type.BIT, exp.DataType.Type.BOOLEAN):
            return True
    convert_cls = getattr(exp, "Convert", None)
    if convert_cls is not None:
        for node in stmt.find_all(convert_cls):
            if isinstance(node.this, exp.DataType) and node.this.this in (
                exp.DataType.Type.BIT,
                exp.DataType.Type.BOOLEAN,
            ):
                return True
    return False


class _StmtScopeContext:
    """Statement-wide lexical type resolver distinguishing BIT/BOOLEAN (`"bool"`), numeric
    (`"numeric"`), and other non-BIT (`"other"`, e.g. NVARCHAR/DATE/UUID) columns.
    Handles:
    - Schema-qualified physical tables (`a.T` vs `c.T`)
    - Local non-BIT column shadowing in correlated subqueries
    - Projected column types through CTEs (`WITH C(F) AS (...)`) and derived tables (`FROM (...) x(F)`)
    - Explicit CTE / derived-table column alias lists and standalone `CAST(1 AS BIT)` expressions
    - UPDATE SET target-only binding."""

    def __init__(self, stmt: exp.Expression) -> None:
        self.declared_bool: set[str] = set()
        self.declared_numeric: set[str] = set()
        self.declared_non_bool: set[str] = set()
        for cd in stmt.find_all(exp.ColumnDef):
            if cd.kind is None or not cd.name:
                continue
            cname = cd.name.lower()
            ck = _classify_dtype_ast(cd.kind)
            if ck == "bit":
                self.declared_bool.add(cname)
            elif ck == "numeric":
                self.declared_numeric.add(cname)
                self.declared_non_bool.add(cname)
            else:
                self.declared_non_bool.add(cname)
        self.has_bool_cast: bool = _stmt_has_explicit_bool_cast(stmt)
        self.has_any_bool_context: bool = bool(
            self.declared_bool or _BIT_COLS or _CORE_BIT_COLS or self.has_bool_cast
        )

        self.ddl_target: tuple[str, str] | None = None
        if isinstance(stmt, exp.Create) and (stmt.args.get("kind") or "").upper() != "VIEW":
            self.ddl_target = _table_ref_of(stmt)
        elif isinstance(stmt, exp.Alter):
            self.ddl_target = _table_ref_of(stmt)

        # Scope cache: id(scope_node) → (alias_to_source, ordered_local_sources)
        # where source is ("table", schema, table) or
        # ("virtual", bool_cols, non_bool_cols, numeric_cols, exposed_cols, has_unresolved_star, ordered_cols)
        self._scope_cache: dict[int, tuple[dict[str, tuple], list[tuple]]] = {}
        # CTE projection map
        self._cte_sources: dict[str, tuple] = {}
        self._resolving_virtual: set[int] = set()

        # Pre-compute CTE projections in declaration order so later CTEs can read earlier CTEs.
        for with_node in stmt.find_all(exp.With):
            for cte in with_node.expressions:
                if not isinstance(cte, exp.CTE):
                    continue
                cname = (cte.alias_or_name or "").lower()
                if not cname:
                    continue
                col_aliases = _table_alias_column_names(cte.args.get("alias"))
                raw_col_aliases = [
                    c.name for c in (cte.args.get("alias").args.get("columns") or []) if getattr(c, "name", None)
                ] if isinstance(cte.args.get("alias"), exp.TableAlias) else []
                bool_cols, non_bool_cols, num_cols, exposed_cols, has_unresolved_star, ordered_cols = self._project_query_types(
                    cte.this, col_aliases=col_aliases, raw_col_aliases=raw_col_aliases
                )
                self._cte_sources[cname] = (
                    "virtual", bool_cols, non_bool_cols, num_cols, exposed_cols, has_unresolved_star, ordered_cols
                )

    def _source_col_type_kind(self, source: tuple, col: str) -> str | None:
        if source[0] == "table":
            return _col_type_kind(source[1], source[2], col)
        bool_cols, non_bool_cols, num_cols = source[1], source[2], source[3]
        if col in bool_cols and col not in non_bool_cols:
            return "bool"
        if col in num_cols and col not in bool_cols:
            return "numeric"
        if col in non_bool_cols and col not in bool_cols:
            return "other"
        return None

    def _expand_source_columns(self, source: tuple) -> tuple[set[str], set[str], set[str], set[str], bool]:
        if source[0] == "virtual":
            return set(source[1]), set(source[2]), set(source[3]), set(source[4]), bool(source[5])
        s, t = source[1], source[2]
        if s:
            bits = {c for (sch, tbl, c) in _BIT_COLS if tbl == t and sch in (s, "")}
            bits |= {c for (sch, tbl, c) in _CORE_BIT_COLS if tbl == t and sch == s}
            non_bits = {c for (sch, tbl, c) in _NON_BIT_COLS if tbl == t and sch in (s, "")}
            nums = {c for (sch, tbl, c) in _NUMERIC_COLS if tbl == t and sch in (s, "")}
        else:
            bits = {c for (_sch, tbl, c) in _BIT_COLS if tbl == t}
            if _CORE_BIT_COLS and (not _DEFAULT_SCHEMA or _DEFAULT_SCHEMA == _CORE_SCHEMA):
                bits |= {c for (_sch, tbl, c) in _CORE_BIT_COLS if tbl == t}
            non_bits = {c for (_sch, tbl, c) in _NON_BIT_COLS if tbl == t}
            nums = {c for (_sch, tbl, c) in _NUMERIC_COLS if tbl == t}
        exposed = bits | non_bits
        unresolved = not self._table_has_known_schema(s, t)
        return bits - non_bits, non_bits - bits, nums - bits, exposed, unresolved

    def _project_select_slots(
        self,
        sel: exp.Select,
    ) -> tuple[
        list[tuple[str, str | None]] | None,
        set[str],
        set[str],
        set[str],
        set[str],
        bool,
    ]:
        """Project one `exp.Select` into ordered `(orig_name, type_kind)` slots when every star is
        resolvable, alongside fallback unordered sets `(bool_cols, non_bool_cols, num_cols,
        exposed_cols, has_unresolved_star)`."""
        bool_cols: set[str] = set()
        non_bool_cols: set[str] = set()
        num_cols: set[str] = set()
        exposed_cols: set[str] = set()
        has_unresolved_star = False
        slots: list[tuple[str, str | None]] | None = []
        alias_to_src, local_sources = self._get_scope_bindings(sel)

        def append_source_star(src: tuple) -> None:
            nonlocal has_unresolved_star, slots
            b, nb, nu, ex, unr = self._expand_source_columns(src)
            bool_cols.update(b)
            non_bool_cols.update(nb)
            num_cols.update(nu)
            exposed_cols.update(ex)
            if unr:
                has_unresolved_star = True
            if slots is not None:
                part = _ordered_columns_for_table(src[1], src[2]) if src[0] == "table" else src[6]
                if part:
                    for col_orig in part:
                        c_kind = (
                            _col_type_kind(src[1], src[2], col_orig)
                            if src[0] == "table"
                            else self._source_col_type_kind(src, col_orig.lower())
                        )
                        slots.append((col_orig, c_kind))
                else:
                    slots = None
                    has_unresolved_star = True

        for proj in sel.expressions:
            if isinstance(proj, exp.Star):
                if not local_sources:
                    has_unresolved_star = True
                    slots = None
                    continue
                for src in local_sources:
                    append_source_star(src)
                continue
            if isinstance(proj, exp.Column) and isinstance(proj.this, exp.Star):
                qual = (proj.table or "").lower()
                if qual in alias_to_src:
                    append_source_star(alias_to_src[qual])
                else:
                    has_unresolved_star = True
                    slots = None
                continue
            if isinstance(proj, exp.Alias):
                raw_default_name = proj.alias or ""
                val = proj.this
            elif isinstance(proj, exp.Column):
                raw_default_name = proj.name or ""
                val = proj
            else:
                raw_default_name = ""
                val = proj
            kind = self._expr_type_kind_in_scope(val, sel)
            if slots is not None:
                slots.append((raw_default_name, kind))
            out_name = raw_default_name.lower()
            if out_name:
                # M19: Retain locally exposed column name EVEN when its expression type is unknown
                # so outer scopes can never shadow or bleed boolean types into local projections.
                exposed_cols.add(out_name)
                if kind == "bool":
                    bool_cols.add(out_name)
                elif kind == "numeric":
                    non_bool_cols.add(out_name)
                    num_cols.add(out_name)
                elif kind == "other":
                    non_bool_cols.add(out_name)
        return slots, bool_cols, non_bool_cols, num_cols, exposed_cols, has_unresolved_star

    @staticmethod
    def _combine_setop_slot_kinds(kinds: list[str | None], is_nulls: list[bool]) -> str | None:
        """M24: Combine branch column types across UNION/EXCEPT/INTERSECT by ordinal using SQL Server
        type-precedence rules (BIT + INT → numeric; BIT + BIT → bool; any non-null unknown → None)."""
        non_null_kinds = [k for k, is_n in zip(kinds, is_nulls) if not is_n]
        if not non_null_kinds:
            return None
        if any(k is None for k in non_null_kinds):
            return None
        uniq = set(non_null_kinds)
        if uniq == {"bool"}:
            return "bool"
        if uniq <= {"bool", "numeric"} and "numeric" in uniq:
            return "numeric"
        if "bool" in uniq and ("other" in uniq or "mixed" in uniq):
            return "mixed"
        if "other" in uniq:
            return "other"
        return None

    @staticmethod
    def _finalize_projected_slots(
        slots: list[tuple[str, str | None]] | None,
        fallback_bool: set[str],
        fallback_non_bool: set[str],
        fallback_num: set[str],
        fallback_exposed: set[str],
        has_unresolved_star: bool,
        col_aliases: list[str] | None,
        raw_col_aliases: list[str] | None,
    ) -> tuple[set[str], set[str], set[str], set[str], bool, list[str] | None]:
        """H6: Apply derived-table / CTE positional aliases AFTER inner star expansion to BOTH
        exposed column names and associated type information. Reject unresolved or mismatched-arity
        aliased projections by returning `ordered_cols=None` and `has_unresolved_star=True`."""
        if col_aliases:
            if slots is not None and len(slots) == len(col_aliases):
                eff_raw = (
                    list(raw_col_aliases)
                    if raw_col_aliases and len(raw_col_aliases) == len(col_aliases)
                    else list(col_aliases)
                )
                bool_cols: set[str] = set()
                non_bool_cols: set[str] = set()
                num_cols: set[str] = set()
                exposed_cols: set[str] = set()
                for low_name, (_orig_name, kind) in zip(col_aliases, slots):
                    if not low_name:
                        continue
                    exposed_cols.add(low_name)
                    if kind == "bool":
                        bool_cols.add(low_name)
                    elif kind == "numeric":
                        non_bool_cols.add(low_name)
                        num_cols.add(low_name)
                    elif kind in ("other", "mixed"):
                        non_bool_cols.add(low_name)
                return bool_cols - non_bool_cols, non_bool_cols - bool_cols, num_cols - bool_cols, exposed_cols, False, eff_raw
            # Unresolved inner star or positional alias arity mismatch: expose alias names as
            # shadowing-safe unknowns and mark `ordered_cols=None` so outer `*` fails closed.
            return set(), set(), set(), {c for c in col_aliases if c}, True, None

        if slots is not None:
            bool_cols = set()
            non_bool_cols = set()
            num_cols = set()
            exposed_cols = set()
            ordered_cols: list[str] | None = []
            for orig_name, kind in slots:
                if ordered_cols is not None:
                    if orig_name:
                        ordered_cols.append(orig_name)
                    else:
                        ordered_cols = None
                low_name = orig_name.lower()
                if not low_name:
                    continue
                exposed_cols.add(low_name)
                if kind == "bool":
                    bool_cols.add(low_name)
                elif kind == "numeric":
                    non_bool_cols.add(low_name)
                    num_cols.add(low_name)
                elif kind in ("other", "mixed"):
                    non_bool_cols.add(low_name)
            return (
                bool_cols - non_bool_cols,
                non_bool_cols - bool_cols,
                num_cols - bool_cols,
                exposed_cols,
                has_unresolved_star,
                ordered_cols,
            )

        return (
            fallback_bool - fallback_non_bool,
            fallback_non_bool - fallback_bool,
            fallback_num - fallback_bool,
            fallback_exposed,
            has_unresolved_star,
            None,
        )

    def _project_values_types(
        self,
        values_node: exp.Values,
        *,
        scope_node: exp.Expression | None = None,
        col_aliases: list[str] | None = None,
        raw_col_aliases: list[str] | None = None,
    ) -> tuple[set[str], set[str], set[str], set[str], bool, list[str] | None]:
        """Project ordered column names and inferred types from an `exp.Values` table constructor
        (`(VALUES (1, N'a', 1), ...) v(ID, N, F)`). Fails closed (`has_unresolved_star=True`,
        `ordered_cols=None`) whenever tuples are empty/ragged or column aliases are absent/mismatched."""
        eff_col_aliases = col_aliases if col_aliases else _table_alias_column_names(values_node.args.get("alias"))
        eff_raw_aliases = raw_col_aliases
        if not eff_raw_aliases and isinstance(values_node.args.get("alias"), exp.TableAlias):
            eff_raw_aliases = [
                c.name for c in (values_node.args["alias"].args.get("columns") or []) if getattr(c, "name", None)
            ]
        tuples = [t for t in (values_node.expressions or []) if isinstance(t, exp.Tuple)]
        if not tuples or not tuples[0].expressions:
            return set(), set(), set(), {c for c in (eff_col_aliases or []) if c}, True, None
        width = len(tuples[0].expressions)
        if any(len(t.expressions) != width for t in tuples):
            return set(), set(), set(), {c for c in (eff_col_aliases or []) if c}, True, None
        if not eff_col_aliases or len(eff_col_aliases) != width:
            return set(), set(), set(), {c for c in (eff_col_aliases or []) if c}, True, None

        eval_scope = scope_node if scope_node is not None else self._enclosing_query_scope(values_node)
        slots: list[tuple[str, str | None]] = []
        for pos in range(width):
            kinds: list[str | None] = []
            is_nulls: list[bool] = []
            for tup in tuples:
                elem = tup.expressions[pos]
                is_null = isinstance(_unwrap_paren(elem), exp.Null)
                is_nulls.append(is_null)
                kinds.append(None if is_null else self._expr_type_kind_in_scope(elem, eval_scope))
            combined = self._combine_setop_slot_kinds(kinds, is_nulls)
            if combined is None and not all(is_nulls):
                # Unresolvable non-null VALUES element: mark non-bool `"other"` so it cannot be
                # silently passed uncoerced into a BIT column without surfacing BOOL-INT-RESIDUAL.
                combined = "other"
            slots.append((eff_raw_aliases[pos] if eff_raw_aliases and len(eff_raw_aliases) == width else eff_col_aliases[pos], combined))

        return self._finalize_projected_slots(
            slots,
            set(),
            set(),
            set(),
            set(),
            False,
            eff_col_aliases,
            eff_raw_aliases,
        )

    def _project_query_types(
        self,
        query_node: exp.Expression | None,
        *,
        col_aliases: list[str] | None = None,
        raw_col_aliases: list[str] | None = None,
        scope_node: exp.Expression | None = None,
    ) -> tuple[set[str], set[str], set[str], set[str], bool, list[str] | None]:
        if query_node is None:
            return set(), set(), set(), set(), True, None
        nid = id(query_node)
        if nid in self._resolving_virtual:
            return set(), set(), set(), set(), True, None
        self._resolving_virtual.add(nid)
        try:
            cur = query_node
            while isinstance(cur, exp.Subquery):
                cur = cur.this
            if isinstance(cur, exp.Values):
                return self._project_values_types(
                    cur,
                    scope_node=scope_node,
                    col_aliases=col_aliases,
                    raw_col_aliases=raw_col_aliases,
                )
            if isinstance(cur, exp.SetOperation):
                # M24: Inspect ALL leaf branches by ordinal rather than only the leftmost branch.
                leaves = _collect_leaf_selects(cur)
                if not leaves:
                    return set(), set(), set(), set(), True, None
                branch_results = [self._project_select_slots(lf) for lf in leaves]
                any_unresolved = any(r[5] for r in branch_results)
                all_slots = [r[0] for r in branch_results]
                if all(s is not None for s in all_slots):
                    width = len(all_slots[0])
                    if width > 0 and all(len(s) == width for s in all_slots):
                        combined_slots: list[tuple[str, str | None]] = []
                        for pos in range(width):
                            orig_name = all_slots[0][pos][0]
                            kinds = [s[pos][1] for s in all_slots]
                            is_nulls = []
                            for lf, s in zip(leaves, all_slots):
                                # Only mark NULL literal when leaf has no star (direct expression index matches).
                                if not _select_has_any_star(lf) and pos < len(lf.expressions):
                                    is_nulls.append(
                                        isinstance(_unwrap_paren(_unwrap_alias_expr(lf.expressions[pos])), exp.Null)
                                    )
                                else:
                                    is_nulls.append(False)
                            combined_slots.append((orig_name, self._combine_setop_slot_kinds(kinds, is_nulls)))
                        return self._finalize_projected_slots(
                            combined_slots,
                            set(),
                            set(),
                            set(),
                            set(),
                            any_unresolved,
                            col_aliases,
                            raw_col_aliases,
                        )
                # Unresolved star or width mismatch across branches: fail closed on types/order while
                # retaining leftmost exposed column names (or explicit aliases) for shadowing safety.
                exposed = {c for c in (col_aliases or []) if c} if col_aliases else set(branch_results[0][4])
                return set(), set(), set(), exposed, True, None
            if not isinstance(cur, exp.Select):
                exposed = {c for c in (col_aliases or []) if c}
                return set(), set(), set(), exposed, True, None

            slots, b, nb, nu, ex, unr = self._project_select_slots(cur)
            return self._finalize_projected_slots(slots, b, nb, nu, ex, unr, col_aliases, raw_col_aliases)
        finally:
            self._resolving_virtual.discard(nid)

    def _enclosing_query_scope(self, node: exp.Expression | None) -> exp.Expression | None:
        cur = node
        while cur is not None:
            if isinstance(cur, (exp.Select, exp.Update, exp.Delete)):
                return cur
            cur = cur.parent
        return None

    def _expr_type_kind_in_scope(self, expr: exp.Expression | None, scope_node: exp.Expression | None) -> str | None:
        if expr is None:
            return None
        inner = _unwrap_paren(expr)
        if isinstance(inner, exp.Coalesce):
            args = ([inner.this] if inner.this is not None else []) + list(inner.args.get("expressions") or [])
            kinds = [self._expr_type_kind_in_scope(a, scope_node) for a in args]
            has_bool = any(k == "bool" for k in kinds)
            has_non_bool = any(k in ("numeric", "other", "mixed") for k in kinds)
            if has_bool and has_non_bool:
                has_non_bool_col_or_expr = any(
                    k in ("numeric", "other", "mixed") and not (_bool_literal(a) is not None)
                    for a, k in zip(args, kinds)
                )
                if has_non_bool_col_or_expr:
                    return "mixed"
            if has_bool:
                return "bool"
            if any(k == "other" for k in kinds):
                return "other"
            if any(k == "numeric" for k in kinds):
                return "numeric"
            return None
        if isinstance(inner, exp.Case):
            arms = [w.args.get("true") for w in (inner.args.get("ifs") or []) if w.args.get("true") is not None]
            if inner.args.get("default") is not None:
                arms.append(inner.args["default"])
            non_null_kinds = {
                self._expr_type_kind_in_scope(a, scope_node)
                for a in arms
                if not isinstance(_unwrap_paren(a), exp.Null)
            }
            non_null_kinds.discard(None)
            if len(non_null_kinds) == 1:
                return next(iter(non_null_kinds))
            if "bool" in non_null_kinds and len(non_null_kinds) > 1:
                return "mixed"
            if "other" in non_null_kinds:
                return "other"
            return None
        if isinstance(inner, exp.If):
            arms = [a for a in (inner.args.get("true"), inner.args.get("false")) if a is not None]
            non_null_kinds = {
                self._expr_type_kind_in_scope(a, scope_node)
                for a in arms
                if not isinstance(_unwrap_paren(a), exp.Null)
            }
            non_null_kinds.discard(None)
            if len(non_null_kinds) == 1:
                return next(iter(non_null_kinds))
            if "bool" in non_null_kinds and len(non_null_kinds) > 1:
                return "mixed"
            if "other" in non_null_kinds:
                return "other"
            return None
        if isinstance(inner, (exp.Count, exp.Sum, exp.Avg)):
            return "numeric"
        if isinstance(inner, (exp.Max, exp.Min)):
            return self._expr_type_kind_in_scope(inner.this, scope_node)
        if isinstance(inner, (exp.Cast, exp.TryCast)):
            to_type = inner.args.get("to")
            if isinstance(to_type, exp.DataType):
                ck = _classify_dtype_ast(to_type)
                return "bool" if ck == "bit" else ("numeric" if ck == "numeric" else "other")
            return "other"
        convert_cls = getattr(exp, "Convert", None)
        if convert_cls is not None and isinstance(inner, convert_cls) and isinstance(inner.this, exp.DataType):
            ck = _classify_dtype_ast(inner.this)
            return "bool" if ck == "bit" else ("numeric" if ck == "numeric" else "other")
        if isinstance(inner, (exp.Boolean, exp.EQ, exp.NEQ, exp.GT, exp.GTE, exp.LT, exp.LTE, exp.And, exp.Or, exp.Not, exp.Is, exp.In, exp.Between, exp.Exists)):
            return "bool"
        if isinstance(inner, (exp.Neg, exp.Add, exp.Sub, exp.Mul, exp.Div, exp.Mod)):
            return "numeric"
        if isinstance(inner, exp.Literal):
            return "other" if inner.is_string else "numeric"
        if isinstance(inner, exp.National):
            return "other"
        if isinstance(inner, exp.Column):
            return self.col_type_kind(inner, start_scope=scope_node)
        if isinstance(inner, exp.Subquery) and isinstance(inner.this, (exp.Select, exp.SetOperation)):
            leaves = _collect_leaf_selects(inner) or []
            if leaves and all(lf.expressions for lf in leaves):
                leaf_kinds = {
                    self._expr_type_kind_in_scope(_unwrap_alias_expr(lf.expressions[0]), lf)
                    for lf in leaves
                }
                leaf_kinds.discard(None)
                if leaf_kinds == {"bool"}:
                    return "bool"
                if leaf_kinds and leaf_kinds <= {"numeric", "bool"} and "numeric" in leaf_kinds:
                    return "numeric"
                if "other" in leaf_kinds:
                    return "other"
        return None

    def expr_type_kind(self, node: exp.Expression | None) -> str | None:
        if node is None:
            return None
        return self._expr_type_kind_in_scope(node, self._enclosing_query_scope(node))

    def _get_scope_bindings(self, scope_node: exp.Expression) -> tuple[dict[str, tuple], list[tuple]]:
        key = id(scope_node)
        cached = self._scope_cache.get(key)
        if cached is not None:
            return cached

        alias_to_src: dict[str, tuple] = {}
        local_sources: list[tuple] = []
        bare_target_refs: list[tuple[str, str]] = []
        # Populate cache before registering FROM/JOIN items so LATERAL / APPLY subqueries can
        # resolve columns from preceding FROM/JOIN sources in the same SELECT without recursing.
        result = (alias_to_src, local_sources)
        self._scope_cache[key] = result

        def register_table(tbl: exp.Table, *, is_update_delete_target: bool = False) -> None:
            tname = (tbl.name or "").lower()
            tschema = _table_schema_lower(tbl)
            alias = (tbl.alias or "").lower()
            if not tname or not isinstance(tbl.this, exp.Identifier):
                # Table-valued function or unnamed table construct: register an opaque unresolved
                # source so `SELECT *` never drops its columns.
                col_aliases = _table_alias_column_names(tbl.args.get("alias"))
                src: tuple = ("virtual", set(), set(), set(), {c for c in col_aliases if c}, True, None)
                local_sources.append(src)
                if alias:
                    alias_to_src[alias] = src
            elif not tschema and tname in self._cte_sources:
                src = self._cte_sources[tname]
                local_sources.append(src)
                if alias:
                    alias_to_src[alias] = src
                alias_to_src.setdefault(tname, src)
            elif is_update_delete_target and not alias and not tschema:
                bare_target_refs.append((tschema, tname))
            else:
                src = ("table", tschema, tname)
                local_sources.append(src)
                if alias:
                    alias_to_src[alias] = src
                alias_to_src.setdefault(tname, src)
            for j in tbl.args.get("joins") or []:
                if isinstance(j, exp.Join):
                    register_item(j.this)

        def register_subquery(subq: exp.Subquery) -> None:
            col_aliases = _table_alias_column_names(subq.args.get("alias"))
            raw_col_aliases = [
                c.name for c in (subq.args.get("alias").args.get("columns") or []) if getattr(c, "name", None)
            ] if isinstance(subq.args.get("alias"), exp.TableAlias) else []
            bool_cols, non_bool_cols, num_cols, exposed_cols, has_unresolved_star, ordered_cols = self._project_query_types(
                subq.this,
                col_aliases=col_aliases,
                raw_col_aliases=raw_col_aliases,
                scope_node=scope_node,
            )
            src: tuple = (
                "virtual", bool_cols, non_bool_cols, num_cols, exposed_cols, has_unresolved_star, ordered_cols
            )
            local_sources.append(src)
            alias = (subq.alias or "").lower()
            if alias:
                alias_to_src[alias] = src
            for j in subq.args.get("joins") or []:
                if isinstance(j, exp.Join):
                    register_item(j.this)

        def register_values(vals: exp.Values) -> None:
            alias_node = vals.args.get("alias")
            col_aliases = _table_alias_column_names(alias_node)
            raw_col_aliases = [
                c.name for c in (alias_node.args.get("columns") or []) if getattr(c, "name", None)
            ] if isinstance(alias_node, exp.TableAlias) else []
            bool_cols, non_bool_cols, num_cols, exposed_cols, has_unresolved_star, ordered_cols = self._project_values_types(
                vals,
                scope_node=scope_node,
                col_aliases=col_aliases,
                raw_col_aliases=raw_col_aliases,
            )
            src: tuple = (
                "virtual", bool_cols, non_bool_cols, num_cols, exposed_cols, has_unresolved_star, ordered_cols
            )
            local_sources.append(src)
            alias = (vals.alias or "").lower()
            if alias:
                alias_to_src[alias] = src
            for j in vals.args.get("joins") or []:
                if isinstance(j, exp.Join):
                    register_item(j.this)

        def register_lateral(lat: exp.Lateral) -> None:
            inner = lat.this
            alias_node = lat.args.get("alias")
            if alias_node is None and isinstance(inner, (exp.Subquery, exp.Values)):
                alias_node = inner.args.get("alias")
            col_aliases = _table_alias_column_names(alias_node)
            raw_col_aliases = [
                c.name for c in (alias_node.args.get("columns") or []) if getattr(c, "name", None)
            ] if isinstance(alias_node, exp.TableAlias) else []
            unwrapped = inner
            while isinstance(unwrapped, exp.Subquery):
                unwrapped = unwrapped.this
            if isinstance(unwrapped, (exp.Select, exp.SetOperation, exp.Values)):
                bool_cols, non_bool_cols, num_cols, exposed_cols, has_unresolved_star, ordered_cols = self._project_query_types(
                    inner,
                    col_aliases=col_aliases,
                    raw_col_aliases=raw_col_aliases,
                    scope_node=scope_node,
                )
                src: tuple = (
                    "virtual", bool_cols, non_bool_cols, num_cols, exposed_cols, has_unresolved_star, ordered_cols
                )
            else:
                # TVF / OPENJSON / unprojectable APPLY: register opaque unresolved source so
                # `SELECT *` never expands with missing columns.
                src = ("virtual", set(), set(), set(), {c for c in col_aliases if c}, True, None)
            local_sources.append(src)
            alias = (lat.alias or "").lower()
            if not alias and isinstance(inner, (exp.Subquery, exp.Values)):
                alias = (inner.alias or "").lower()
            if alias:
                alias_to_src[alias] = src
            for j in lat.args.get("joins") or []:
                if isinstance(j, exp.Join):
                    register_item(j.this)

        def register_item(item: exp.Expression | None) -> None:
            if item is None:
                return
            if isinstance(item, exp.Table):
                register_table(item)
            elif isinstance(item, exp.Subquery):
                register_subquery(item)
            elif isinstance(item, exp.Values):
                register_values(item)
            elif isinstance(item, exp.Lateral):
                register_lateral(item)
            else:
                col_aliases = _table_alias_column_names(item.args.get("alias"))
                src: tuple = ("virtual", set(), set(), set(), {c for c in col_aliases if c}, True, None)
                local_sources.append(src)
                alias = (item.alias or "").lower()
                if alias:
                    alias_to_src[alias] = src
                for j in item.args.get("joins") or []:
                    if isinstance(j, exp.Join):
                        register_item(j.this)

        if isinstance(scope_node, exp.Select):
            frm = scope_node.args.get("from_") or scope_node.args.get("from")
            if frm is not None:
                register_item(frm.this)
            for j in scope_node.args.get("joins") or []:
                if isinstance(j, exp.Join):
                    register_item(j.this)
        elif isinstance(scope_node, (exp.Update, exp.Delete)):
            if isinstance(scope_node.this, exp.Table):
                register_table(scope_node.this, is_update_delete_target=True)
            if isinstance(scope_node, exp.Update):
                frm = scope_node.args.get(_UPDATE_FROM_KEY)
                if frm is not None:
                    register_item(frm.this)
            else:
                for tbl in scope_node.args.get("tables") or []:
                    if isinstance(tbl, exp.Table):
                        register_table(tbl, is_update_delete_target=True)
                dfrm = scope_node.args.get("from_") or scope_node.args.get("from")
                if dfrm is not None:
                    register_item(dfrm.this)
            for j in scope_node.args.get("joins") or []:
                if isinstance(j, exp.Join):
                    register_item(j.this)
            for u in _iter_using_items(scope_node):
                register_item(u)
            for tschema, tname in bare_target_refs:
                if tname not in alias_to_src:
                    src = ("table", tschema, tname)
                    local_sources.append(src)
                    alias_to_src[tname] = src

        result = (alias_to_src, local_sources)
        self._scope_cache[key] = result
        return result

    def _table_has_known_schema(self, schema: str, table: str) -> bool:
        if schema:
            return any(t == table and s in (schema, "") for (s, t, _) in _BIT_COLS) or any(
                t == table and s in (schema, "") for (s, t, _) in _NON_BIT_COLS
            )
        return any(t == table for (_, t, _) in _BIT_COLS) or any(t == table for (_, t, _) in _NON_BIT_COLS)

    def col_type_kind(
        self,
        node: exp.Expression | None,
        *,
        start_scope: exp.Expression | None = None,
    ) -> str | None:
        if node is None:
            return None
        inner = _unwrap_paren(node)
        if isinstance(inner, exp.Coalesce):
            args = ([inner.this] if inner.this is not None else []) + list(inner.args.get("expressions") or [])
            kinds = [self.col_type_kind(a, start_scope=start_scope) for a in args]
            has_bool = any(k == "bool" for k in kinds)
            has_non_bool_col = any(
                k in ("numeric", "other", "mixed") and isinstance(_unwrap_paren(a), exp.Column)
                for a, k in zip(args, kinds)
            )
            if has_bool and has_non_bool_col:
                return "mixed"
            if has_bool:
                return "bool"
            if any(k == "other" for k in kinds):
                return "other"
            if any(k == "numeric" for k in kinds):
                return "numeric"
            return None
        if not isinstance(inner, exp.Column):
            return None
        col = (inner.name or "").lower()
        if not col:
            return None
        qual = (inner.table or "").lower()

        saw_query_scope = False
        cur = start_scope if start_scope is not None else inner.parent
        while cur is not None:
            if isinstance(cur, (exp.Select, exp.Update, exp.Delete)):
                saw_query_scope = True
                alias_to_src, local_sources = self._get_scope_bindings(cur)
                if qual:
                    if qual in alias_to_src:
                        return self._source_col_type_kind(alias_to_src[qual], col)
                else:
                    found_kinds: set[str] = set()
                    has_unknown_local_source = False
                    for src in local_sources:
                        k = self._source_col_type_kind(src, col)
                        if k is not None:
                            found_kinds.add(k)
                        elif src[0] == "table" and not self._table_has_known_schema(src[1], src[2]):
                            has_unknown_local_source = True
                        elif src[0] == "virtual" and (col in src[4] or src[5]):
                            # M19: Local CTE/derived-table exposes `col` (with unknown type) or an
                            # unresolved star — stop outward resolution so outer boolean types never bleed in.
                            has_unknown_local_source = True
                    if found_kinds == {"bool"}:
                        return "bool"
                    if found_kinds == {"numeric"}:
                        return "numeric"
                    if found_kinds == {"other"}:
                        return "other"
                    if found_kinds:
                        return "other"
                    if has_unknown_local_source:
                        return None
            cur = cur.parent

        if saw_query_scope:
            return None

        if col in self.declared_bool:
            return "bool"
        if col in self.declared_numeric:
            return "numeric"
        if col in self.declared_non_bool:
            return "other"
        if self.ddl_target is not None:
            tschema, tname = self.ddl_target
            if qual and qual != tname:
                return None
            return _col_type_kind(tschema, tname, col)
        return None

    def col_bool_status(
        self,
        node: exp.Expression | None,
        *,
        start_scope: exp.Expression | None = None,
    ) -> bool | None:
        kind = self.col_type_kind(node, start_scope=start_scope)
        if kind == "bool":
            return True
        if kind in ("numeric", "other", "mixed"):
            return False
        return None

    def is_bool(self, node: exp.Expression | None) -> bool:
        """M21: True for boolean-typed columns AND boolean-valued expressions (CAST/TRY_CAST/CONVERT
        to BIT/BOOLEAN, boolean COALESCE, boolean CASE/IIF, boolean literal)."""
        if node is None:
            return False
        inner = _unwrap_paren(node)
        if isinstance(inner, exp.Column):
            return self.col_type_kind(inner) == "bool"
        convert_cls = getattr(exp, "Convert", None)
        bool_expr_types = (exp.Cast, exp.TryCast, exp.Coalesce, exp.Case, exp.If, exp.Boolean)
        if convert_cls is not None:
            bool_expr_types = bool_expr_types + (convert_cls,)
        if isinstance(inner, bool_expr_types):
            return self.expr_type_kind(inner) == "bool"
        return False

    def is_known_numeric_col(self, node: exp.Expression | None) -> bool:
        return isinstance(_unwrap_paren(node), exp.Column) and self.col_type_kind(node) == "numeric"

    def is_known_non_bool_col(self, node: exp.Expression | None) -> bool:
        return isinstance(_unwrap_paren(node), exp.Column) and self.col_type_kind(node) in ("numeric", "other")

    def is_update_set_lhs_bool(self, upd: exp.Update, lhs: exp.Expression) -> bool:
        inner = _unwrap_paren(lhs)
        if not isinstance(inner, exp.Column) or not inner.name:
            return False
        target = _update_target_table(upd)
        if target is None:
            return False
        return _col_bool_status(target[0], target[1], inner.name.lower()) is True


def _boolean_columns_for(stmt: exp.Expression) -> set[str]:
    """Lower-cased names of columns declared BIT/BOOLEAN directly in `stmt` (CREATE/ALTER
    ColumnDef) or belonging to `stmt`'s target table in `_BIT_COLS`."""
    cols = {
        cd.name.lower()
        for cd in stmt.find_all(exp.ColumnDef)
        if cd.kind is not None and cd.kind.this in (exp.DataType.Type.BIT, exp.DataType.Type.BOOLEAN)
    }
    ref = _table_ref_of(stmt)
    if ref is not None:
        tschema, tname = ref
        for (s, t, c) in _BIT_COLS:
            if t == tname and (not tschema or s in (tschema, "")):
                cols.add(c)
    return cols


def _unwrap_paren(x: exp.Expression) -> exp.Expression:
    while isinstance(x, exp.Paren):  # SS wraps the literal in parens: `IsActive = (1)`
        x = x.this
    return x


def _bool_literal(node: exp.Expression | None):
    """The paren-unwrapped node as exp.true()/false() if it is a `0`/`1` integer literal,
    else None. Used to decide whether a comparand should be coerced to a PG boolean."""
    if node is None:
        return None
    node = _unwrap_paren(node)
    if isinstance(node, exp.Literal) and not node.is_string and node.name in ("0", "1"):
        return exp.true() if node.name == "1" else exp.false()
    return None


def _is_numeric_literal(node: exp.Expression | None) -> bool:
    """True when `node` is any numeric literal (0, 1, 2, -1, 1.5, etc.), optionally negated/parenthesized."""
    if node is None:
        return False
    inner = _unwrap_paren(node)
    if isinstance(inner, exp.Neg):
        inner = _unwrap_paren(inner.this)
    return isinstance(inner, exp.Literal) and not inner.is_string


def _is_bool_col(node: exp.Expression, bool_cols: set[str]) -> bool:
    node = _unwrap_paren(node)
    return isinstance(node, exp.Column) and node.name.lower() in bool_cols


def _subquery_col0_classification(
    subq: exp.Expression,
    ctx: _StmtScopeContext,
) -> str:
    """Classify the 1st projected column across all leaf SELECT branches of `subq`:
    - `'pure_bool_01'` when every leaf projects NULL, boolean, 0/1 literal, or pure 0/1 CASE/COALESCE
    - `'numeric'`      when at least one leaf projects a numeric column/expression and every leaf
                       is numeric-compatible (never NVARCHAR/TEXT)
    - `'other'`        otherwise (text, unknown, star, or non-SELECT)."""
    leaves = _collect_leaf_selects(subq)
    if not leaves:
        return "other"
    for leaf in leaves:
        if not leaf.expressions:
            return "other"
        first = leaf.expressions[0]
        if isinstance(first, exp.Star) or (isinstance(first, exp.Column) and isinstance(first.this, exp.Star)):
            return "other"
    if all(_is_pure_bool_or_01_expr(leaf.expressions[0], ctx, leaf) for leaf in leaves):
        return "pure_bool_01"
    if all(_is_numeric_compat_expr(leaf.expressions[0], ctx, leaf) for leaf in leaves):
        return "numeric"
    return "other"


def _cast_bool_leaves_to_int(subq: exp.Expression, ctx: _StmtScopeContext) -> None:
    """M20: When comparing or coercing a scalar/IN set-operation subquery containing both INT and
    BIT/BOOLEAN branches, cast every boolean branch's first column to INT so PostgreSQL does not
    reject the mixed-type UNION/EXCEPT/INTERSECT."""
    leaves = _collect_leaf_selects(subq) or []
    for lf in leaves:
        if not lf.expressions:
            continue
        val = _unwrap_alias_expr(lf.expressions[0])
        if val is not None and ctx._expr_type_kind_in_scope(val, lf) == "bool":
            cast_int = exp.Cast(this=val.copy(), to=exp.DataType.build("INT"))
            if isinstance(lf.expressions[0], exp.Alias):
                lf.expressions[0].set("this", cast_int)
            else:
                ne = list(lf.expressions)
                ne[0] = cast_int
                lf.set("expressions", ne)


def _subquery_has_non_literal_numeric(subq: exp.Expression, ctx: _StmtScopeContext) -> bool:
    """True when at least one leaf SELECT of `subq` projects a non-literal numeric expression
    (column, aggregate like MAX/MIN/SUM/COUNT, arithmetic, or numeric CAST) rather than a bare
    non-0/1 literal such as `(SELECT 2)`."""
    leaves = _collect_leaf_selects(subq) or []
    for lf in leaves:
        if not lf.expressions:
            continue
        val = _unwrap_paren(_unwrap_alias_expr(lf.expressions[0]))
        if _is_numeric_literal(val) or isinstance(val, exp.Null):
            continue
        if ctx._expr_type_kind_in_scope(val, lf) == "numeric":
            return True
    return False


def _normalize_setop_branch_types(stmt: exp.Expression) -> exp.Expression:
    """M24: Inspect every `exp.SetOperation` (including derived tables and CTEs) across ALL leaf
    branches by ordinal and normalize mixed BOOLEAN/INT branches before outer projection and
    coercion run:
      - all branches pure bool/0/1/NULL with at least one bool → coerce 0/1 literals to FALSE/TRUE
        (unless directly inserted into a known numeric column, in which case cast bool → INT);
      - mixed bool + numeric (column/expression/non-01 literal) → cast every bool branch at that
        ordinal to `CAST(... AS INT)` (preserving the first leaf's exposed column name via alias
        when inside a derived table or CTE so `u.Col` remains valid in PostgreSQL)."""
    ctx = _StmtScopeContext(stmt)
    if not ctx.has_any_bool_context:
        return stmt

    # Walk post-order (deepest inner derived/CTE set-operations first) so outer set-operations
    # and queries see the normalized types of inner set-operations.
    setops = [
        node for node in stmt.walk(bfs=False)
        if isinstance(node, exp.SetOperation) and not isinstance(node.parent, exp.SetOperation)
    ]
    if not setops:
        return stmt

    mutated_any = False
    for setop in setops:
        if mutated_any:
            ctx = _StmtScopeContext(stmt)
            mutated_any = False
        leaves = _collect_leaf_selects(setop)
        if not leaves or len(leaves) < 2:
            continue

        # Determine if this setop defines a named derived table / CTE whose leaf 0 names columns.
        parent = setop.parent
        while isinstance(parent, exp.Subquery) and not parent.alias and isinstance(parent.parent, exp.Subquery):
            parent = parent.parent
        is_named_virtual = isinstance(parent, exp.CTE) or (isinstance(parent, exp.Subquery) and bool(parent.alias))

        # Check if this setop is directly feeding an INSERT into known columns.
        insert_target_kinds: dict[int, str | None] = {}
        if isinstance(setop.parent, exp.Insert) and isinstance(setop.parent.this, exp.Schema):
            itbl = setop.parent.this.this
            if isinstance(itbl, exp.Table) and itbl.name:
                isch = _table_schema_lower(itbl)
                itn = itbl.name.lower()
                for idx, col_id in enumerate(setop.parent.this.expressions):
                    insert_target_kinds[idx] = _col_type_kind(isch, itn, (col_id.name or "").lower())

        # Resolve per-leaf expression lists (non-mutating first so we only expand stars when a
        # genuine cross-branch type normalization is needed).
        leaf_exprs: list[list[exp.Expression]] = []
        leaf_had_star: list[bool] = []
        resolvable = True
        for lf in leaves:
            if _select_has_any_star(lf):
                exp_list, _did, unr = _compute_expanded_select_exprs(lf, ctx, expand_all=True)
                if unr is not None or exp_list is None:
                    resolvable = False
                    break
                leaf_exprs.append(exp_list)
                leaf_had_star.append(True)
            else:
                leaf_exprs.append(list(lf.expressions))
                leaf_had_star.append(False)
        if not resolvable:
            continue

        width = len(leaf_exprs[0])
        if width == 0 or any(len(ex) != width for ex in leaf_exprs):
            continue

        # Decide per-ordinal normalization actions before committing any star expansion.
        actions: dict[int, str] = {}
        for pos in range(width):
            kinds = [
                ctx._expr_type_kind_in_scope(_unwrap_alias_expr(exprs[pos]), lf)
                for lf, exprs in zip(leaves, leaf_exprs)
            ]
            is_nulls = [
                isinstance(_unwrap_paren(_unwrap_alias_expr(exprs[pos])), exp.Null)
                for exprs in leaf_exprs
            ]
            has_bool = any(k == "bool" for k in kinds)
            has_non_bool = any((not is_n) and k != "bool" for k, is_n in zip(kinds, is_nulls))
            if not (has_bool and has_non_bool):
                continue
            if all(_is_pure_bool_or_01_expr(exprs[pos], ctx, lf) for lf, exprs in zip(leaves, leaf_exprs)):
                if insert_target_kinds.get(pos) == "numeric":
                    actions[pos] = "cast_bool_to_int"
                else:
                    actions[pos] = "coerce_01_to_bool"
            elif all(_is_numeric_compat_expr(exprs[pos], ctx, lf) for lf, exprs in zip(leaves, leaf_exprs)):
                actions[pos] = "cast_bool_to_int"

        if not actions:
            continue

        # Commit expanded star lists onto any leaf that had stars.
        for lf, exprs, had_star in zip(leaves, leaf_exprs, leaf_had_star):
            if had_star:
                lf.set("expressions", exprs)

        for pos, action in actions.items():
            if action == "coerce_01_to_bool":
                for lf in leaves:
                    _coerce_insert_source(lf, [pos], is_bool_fn=ctx.is_bool, is_numeric_col_fn=None, ctx=ctx)
                mutated_any = True
            elif action == "cast_bool_to_int":
                for lf_idx, lf in enumerate(leaves):
                    orig_expr = lf.expressions[pos]
                    val = _unwrap_alias_expr(orig_expr)
                    if val is not None and ctx._expr_type_kind_in_scope(val, lf) == "bool":
                        cast_int = exp.Cast(this=val.copy(), to=exp.DataType.build("INT"))
                        if isinstance(orig_expr, exp.Alias):
                            orig_expr.set("this", cast_int)
                        else:
                            new_exprs = list(lf.expressions)
                            if lf_idx == 0 and is_named_virtual and isinstance(val, exp.Column) and val.name:
                                new_exprs[pos] = exp.Alias(this=cast_int, alias=exp.to_identifier(val.name))
                            else:
                                new_exprs[pos] = cast_int
                            lf.set("expressions", new_exprs)
                mutated_any = True

    return stmt


def _rewrite_boolean_int_comparisons(stmt: exp.Expression) -> exp.Expression:
    """Coerce `<bitcol> <op> 0/1` → `<bitcol> <op> TRUE/FALSE` for any column or expression known
    to be BIT/BOOLEAN, in ANY syntactic context — CHECK, WHERE, SET assignment, JOIN ON, INSERT…SELECT,
    CREATE VIEW, UPDATE/DELETE — and across `=`, `<>`/`!=`, `IN (…)`, `COALESCE`, `CASE`, and `IIF`.
    Mutates nodes in-place so sqlglot's top-down `transform` continues descending into nested
    `COALESCE`/`ISNULL`, `CASE`, and `IIF` children."""
    ctx = _StmtScopeContext(stmt)
    if not ctx.has_any_bool_context:
        return stmt

    def fix(node: exp.Expression) -> exp.Expression:
        if isinstance(node, exp.Coalesce):
            args = ([node.this] if node.this is not None else []) + list(node.args.get("expressions") or [])
            if any(ctx.is_bool(a) for a in args) and not any(ctx.is_known_non_bool_col(a) for a in args):
                if node.this is not None:
                    lit = _bool_literal(node.this)
                    if lit is not None:
                        node.set("this", lit)
                exprs = node.args.get("expressions")
                if exprs:
                    node.set("expressions", [(_bool_literal(e) or e) for e in exprs])
            return node

        upd = _is_update_set_assignment(node)
        if upd is not None:
            if ctx.is_update_set_lhs_bool(upd, node.this):
                coerced = _coerce_bool_value_expr(
                    node.expression,
                    is_bool_fn=ctx.is_bool,
                    is_numeric_col_fn=ctx.is_known_numeric_col,
                    ctx=ctx,
                )
                if coerced is not None:
                    node.set("expression", coerced)
            return node

        if isinstance(node, (exp.EQ, exp.NEQ)):
            left, right = node.this, node.expression
            if ctx.is_bool(left):
                lit = _bool_literal(right)
                if lit is not None:
                    node.set("expression", lit)
                else:
                    r_inner = _unwrap_paren(right)
                    if isinstance(r_inner, exp.Subquery) and isinstance(r_inner.this, (exp.Select, exp.SetOperation)):
                        cls = _subquery_col0_classification(r_inner, ctx)
                        if cls == "pure_bool_01":
                            _coerce_insert_source(r_inner.this, [0], is_bool_fn=ctx.is_bool, is_numeric_col_fn=None, ctx=ctx)
                        elif cls == "numeric" and _subquery_has_non_literal_numeric(r_inner, ctx):
                            # M20: Cast any boolean UNION/EXCEPT/INTERSECT branch to INT before comparing.
                            _cast_bool_leaves_to_int(r_inner, ctx)
                            node.set("this", exp.Cast(this=left.copy(), to=exp.DataType.build("INT")))
            elif ctx.is_bool(right):
                lit = _bool_literal(left)
                if lit is not None:
                    node.set("this", lit)
                else:
                    l_inner = _unwrap_paren(left)
                    if isinstance(l_inner, exp.Subquery) and isinstance(l_inner.this, (exp.Select, exp.SetOperation)):
                        cls = _subquery_col0_classification(l_inner, ctx)
                        if cls == "pure_bool_01":
                            _coerce_insert_source(l_inner.this, [0], is_bool_fn=ctx.is_bool, is_numeric_col_fn=None, ctx=ctx)
                        elif cls == "numeric" and _subquery_has_non_literal_numeric(l_inner, ctx):
                            _cast_bool_leaves_to_int(l_inner, ctx)
                            node.set("expression", exp.Cast(this=right.copy(), to=exp.DataType.build("INT")))
            return node

        if isinstance(node, exp.In) and ctx.is_bool(node.this):
            exprs = node.args.get("expressions")
            if exprs:
                node.set("expressions", [(_bool_literal(e) or e) for e in exprs])
            subq = node.args.get("query")
            if subq is not None:
                cls = _subquery_col0_classification(subq, ctx)
                if cls == "pure_bool_01":
                    _coerce_insert_source(
                        subq,
                        [0],
                        is_bool_fn=ctx.is_bool,
                        is_numeric_col_fn=None,
                        ctx=ctx,
                    )
                elif cls == "numeric":
                    _cast_bool_leaves_to_int(subq, ctx)
                    node.set("this", exp.Cast(this=node.this.copy(), to=exp.DataType.build("INT")))
            return node
        return node

    return stmt.transform(fix, copy=False)


def _has_residual_non_bool_for_bool(expr: exp.Expression | None, ctx: _StmtScopeContext | None = None) -> bool:
    """True when `expr` assigned/inserted/compared into a BIT/BOOLEAN position still contains
    an uncoerced numeric literal, arithmetic, known non-boolean column/aggregate/expression,
    non-boolean CAST, mixed/numeric COALESCE, CASE/IIF branch, or scalar subquery (M21)."""
    if expr is None:
        return False
    inner = _unwrap_paren(expr)
    if isinstance(inner, exp.Alias):
        return _has_residual_non_bool_for_bool(inner.this, ctx)
    if _is_numeric_literal(inner):
        return True
    if isinstance(inner, (exp.Add, exp.Sub, exp.Mul, exp.Div, exp.Mod, exp.Neg)):
        return True
    if isinstance(inner, (exp.Count, exp.Sum, exp.Avg)):
        return True
    if isinstance(inner, (exp.Cast, exp.TryCast)):
        to_t = inner.args.get("to")
        if isinstance(to_t, exp.DataType) and to_t.this not in (exp.DataType.Type.BIT, exp.DataType.Type.BOOLEAN):
            return True
        return False
    if ctx is not None and isinstance(inner, exp.Column) and ctx.is_known_non_bool_col(inner):
        return True
    if isinstance(inner, exp.Coalesce):
        args = ([inner.this] if inner.this is not None else []) + list(inner.args.get("expressions") or [])
        return any(_has_residual_non_bool_for_bool(a, ctx) for a in args)
    if isinstance(inner, exp.Case):
        for w in inner.args.get("ifs") or []:
            if _has_residual_non_bool_for_bool(w.args.get("true"), ctx):
                return True
        if _has_residual_non_bool_for_bool(inner.args.get("default"), ctx):
            return True
        return False
    if isinstance(inner, exp.If):
        if _has_residual_non_bool_for_bool(inner.args.get("true"), ctx):
            return True
        if _has_residual_non_bool_for_bool(inner.args.get("false"), ctx):
            return True
        return False
    if isinstance(inner, exp.Subquery):
        return _source_has_residual_non_bool_at(inner.this, [0], ctx)
    if ctx is not None and not isinstance(inner, (exp.Null, exp.Boolean)):
        kind = ctx.expr_type_kind(inner)
        if kind in ("numeric", "other", "mixed"):
            return True
    return False


def _source_has_residual_non_bool_at(
    source: exp.Expression | None,
    bool_pos: list[int],
    ctx: _StmtScopeContext | None = None,
) -> bool:
    if source is None:
        return False
    if isinstance(source, exp.Values):
        for tup in source.expressions:
            if isinstance(tup, exp.Tuple):
                for i in bool_pos:
                    if i < len(tup.expressions) and _has_residual_non_bool_for_bool(tup.expressions[i], ctx):
                        return True
        return False
    if isinstance(source, exp.Select):
        if bool_pos and _select_has_star_at_or_before(source, max(bool_pos)):
            return True
        for i in bool_pos:
            if i < len(source.expressions) and _has_residual_non_bool_for_bool(source.expressions[i], ctx):
                return True
        return False
    if isinstance(source, exp.SetOperation):
        return _source_has_residual_non_bool_at(source.this, bool_pos, ctx) or _source_has_residual_non_bool_at(
            source.expression, bool_pos, ctx
        )
    if isinstance(source, exp.Subquery):
        return _source_has_residual_non_bool_at(source.this, bool_pos, ctx)
    return False


def _residual_boolean_int(stmt: exp.Expression) -> list[str]:
    """Self-check: after coercion + the full rewrite pipeline, find any surviving
    boolean/non-boolean mismatch (literal, column, COALESCE, scalar subquery, IN, INSERT,
    UPDATE SET) that PostgreSQL would reject."""
    ctx = _StmtScopeContext(stmt)
    if not ctx.has_any_bool_context:
        return []

    hits: list[str] = []
    for node in stmt.walk():
        upd = _is_update_set_assignment(node)
        if upd is not None:
            if ctx.is_update_set_lhs_bool(upd, node.this) and _has_residual_non_bool_for_bool(node.expression, ctx):
                hits.append(node.sql(dialect=MJPostgres))
            continue

        if isinstance(node, exp.Insert) and isinstance(node.this, exp.Schema):
            tbl = node.this.this
            if isinstance(tbl, exp.Table) and tbl.name:
                tschema = _table_schema_lower(tbl)
                tname = tbl.name.lower()
                cols = [c.name.lower() for c in node.this.expressions]
                bool_pos = [i for i, c in enumerate(cols) if _col_bool_status(tschema, tname, c) is True]
                if bool_pos and _source_has_residual_non_bool_at(node.expression, bool_pos, ctx):
                    hits.append(node.sql(dialect=MJPostgres))
            continue

        if isinstance(node, (exp.EQ, exp.NEQ, exp.GT, exp.GTE, exp.LT, exp.LTE)):
            if (ctx.is_bool(node.this) and _has_residual_non_bool_for_bool(node.expression, ctx)) or (
                ctx.is_bool(node.expression) and _has_residual_non_bool_for_bool(node.this, ctx)
            ):
                hits.append(node.sql(dialect=MJPostgres))
        elif isinstance(node, exp.In) and ctx.is_bool(node.this):
            if any(_has_residual_non_bool_for_bool(e, ctx) for e in (node.args.get("expressions") or [])):
                hits.append(node.sql(dialect=MJPostgres))
            elif node.args.get("query") is not None and _source_has_residual_non_bool_at(
                node.args.get("query"), [0], ctx
            ):
                hits.append(node.sql(dialect=MJPostgres))
        elif isinstance(node, exp.Coalesce):
            args = ([node.this] if node.this is not None else []) + list(node.args.get("expressions") or [])
            if any(ctx.is_bool(a) for a in args) and any(_has_residual_non_bool_for_bool(a, ctx) for a in args):
                hits.append(node.sql(dialect=MJPostgres))
        elif isinstance(node, exp.Case) and node.this is not None and ctx.is_bool(node.this):
            if any(_has_residual_non_bool_for_bool(w.this, ctx) for w in node.args.get("ifs", [])):
                hits.append(node.sql(dialect=MJPostgres))
        elif isinstance(node, exp.SetOperation) and not isinstance(node.parent, exp.SetOperation):
            # M24: Report any surviving mixed BOOLEAN / non-BOOLEAN set-operation branch mismatch
            # that PostgreSQL would reject (`UNION types boolean and ... cannot be matched`).
            leaves = _collect_leaf_selects(node)
            if leaves and len(leaves) >= 2:
                branch_slots = [ctx._project_select_slots(lf)[0] for lf in leaves]
                if all(s is not None for s in branch_slots):
                    width = len(branch_slots[0])
                    if width > 0 and all(len(s) == width for s in branch_slots):
                        for pos in range(width):
                            kinds = [s[pos][1] for s in branch_slots]
                            is_nulls = [
                                (
                                    not _select_has_any_star(lf)
                                    and pos < len(lf.expressions)
                                    and isinstance(_unwrap_paren(_unwrap_alias_expr(lf.expressions[pos])), exp.Null)
                                )
                                for lf in leaves
                            ]
                            has_bool = any(k == "bool" for k in kinds)
                            has_incompatible = any(
                                (not is_n) and k in ("numeric", "other", "mixed")
                                for k, is_n in zip(kinds, is_nulls)
                            )
                            if has_bool and has_incompatible:
                                hits.append(node.sql(dialect=MJPostgres))
                                break
        elif isinstance(node, exp.Values):
            # Report any VALUES column mixing BOOLEAN and non-BOOLEAN entries across tuples
            # (`VALUES types boolean and integer cannot be matched` in PostgreSQL).
            tuples = [t for t in (node.expressions or []) if isinstance(t, exp.Tuple)]
            if len(tuples) >= 2 and tuples[0].expressions:
                width = len(tuples[0].expressions)
                if all(len(t.expressions) == width for t in tuples):
                    eval_scope = ctx._enclosing_query_scope(node)
                    for pos in range(width):
                        has_bool = False
                        has_incompatible = False
                        for tup in tuples:
                            elem = tup.expressions[pos]
                            if isinstance(_unwrap_paren(elem), exp.Null):
                                continue
                            kind = ctx._expr_type_kind_in_scope(elem, eval_scope)
                            if kind == "bool":
                                has_bool = True
                            elif kind in ("numeric", "other", "mixed"):
                                has_incompatible = True
                        if has_bool and has_incompatible:
                            hits.append(node.sql(dialect=MJPostgres))
                            break
        elif isinstance(node, exp.Between) and ctx.is_bool(node.this):
            if _has_residual_non_bool_for_bool(node.args.get("low"), ctx) or _has_residual_non_bool_for_bool(
                node.args.get("high"), ctx
            ):
                hits.append(node.sql(dialect=MJPostgres))
    return hits


def _strip_national(node: exp.Expression) -> exp.Expression:
    """N'...' (exp.National) → plain string literal; PG has no N-prefixed literals."""
    if isinstance(node, exp.National):
        return exp.Literal.string(node.name)
    return node


_DDL_ORDERED_PARENTS = tuple(
    t for t in (
        getattr(exp, name, None)
        for name in (
            "Index",
            "IndexParameters",
            "IndexColumnConstraint",
            "PrimaryKey",
            "UniqueColumnConstraint",
            "ClusteredColumnConstraint",
            "NonClusteredColumnConstraint",
        )
    )
    if t is not None
)


def _is_ddl_index_or_constraint_ordered(node: exp.Ordered) -> bool:
    """M22: True ONLY when `node` belongs to an index or PK/UNIQUE constraint column list
    (never a query or window `ORDER BY`, where T-SQL's ASC=NULLS FIRST / DESC=NULLS LAST
    semantics differ from PostgreSQL's defaults and MUST be preserved)."""
    parent = node.parent
    if isinstance(parent, exp.Order):
        return False
    while isinstance(parent, exp.Schema):
        parent = parent.parent
    return isinstance(parent, _DDL_ORDERED_PARENTS)


def _strip_nulls_ordering(node: exp.Expression) -> exp.Expression:
    """M22: sqlglot adds NULLS FIRST/LAST to ordered PK/UNIQUE/index DDL columns; strip it ONLY
    inside index and constraint definitions so query/window ORDER BY keeps T-SQL NULL ordering."""
    if (
        isinstance(node, exp.Ordered)
        and node.args.get("nulls_first") is not None
        and _is_ddl_index_or_constraint_ordered(node)
    ):
        node.set("nulls_first", None)
    return node


def _strip_collate(node: exp.Expression) -> exp.Expression:
    """Drop SS collations on COLUMN DEFINITIONS (`CREATE TABLE c … COLLATE x`) — PG doesn't have
    them and a column's storage collation carries no comparison semantics that must be preserved.

    EXPRESSION collations (`c COLLATE Latin1_General_BIN2 <> 'y'`) are deliberately NOT handled
    here: they change comparison semantics (a `_BIN2`/`_CS_` qualifier forces case-sensitive
    matching that the surrounding default-collation `=` does not), so naively dropping them silently
    breaks the statement. Those are reported as unhandled upstream so the migration falls back to a
    hand-authored PG form."""
    if isinstance(node, exp.ColumnDef):
        kept = [
            c for c in node.args.get("constraints", [])
            if not (isinstance(c, exp.ColumnConstraint) and isinstance(c.kind, exp.CollateColumnConstraint))
        ]
        node.set("constraints", kept)
    return node


def _drop_isjson_checks(node: exp.Expression) -> exp.Expression:
    """Drop CHECK constraints using ISJSON() — PG has no ISJSON (validity enforced elsewhere).

    Detection is by the ISJSON *function call* (exp.Anonymous via _contains_isjson_call), never a
    substring of rendered SQL — so a CHECK on a column NAMED `IsJsonEnabled` or comparing to the
    literal 'ISJSON' is preserved (issue #3252 review). Filtering is per INDIVIDUAL constraint: an
    `ADD CONSTRAINT pk PRIMARY KEY (...), CONSTRAINT ck CHECK (ISJSON(...))` drops only the ISJSON
    check and KEEPS the sibling PK/FK — previously the whole AddConstraint (hence the sibling) was
    silently lost. Column-level checks are filtered on the ColumnDef; a table-level named CHECK
    that is entirely ISJSON is removed outright (return None); an ALTER left with no actions is
    dropped downstream by the empty-ALTER guard. Runs BEFORE _rewrite_isjson_eq/_bare, so a
    CHECK-context ISJSON is still an exp.Anonymous when this pass inspects it.
    """
    if isinstance(node, exp.ColumnDef):
        kept = [
            c for c in node.args.get("constraints", [])
            if not (
                isinstance(c, exp.ColumnConstraint)
                and isinstance(c.kind, exp.CheckColumnConstraint)
                and _contains_isjson_call(c.kind)
            )
        ]
        node.set("constraints", kept)
        return node
    if isinstance(node, exp.AddConstraint):
        exprs = node.args.get("expressions") or []
        kept = [e for e in exprs if not _contains_isjson_call(e)]
        if not kept:
            return None  # every action was an ISJSON check → drop the whole ADD (ALTER-ACTIONLESS)
        node.set("expressions", kept)
        return node
    if isinstance(node, exp.Constraint) and _contains_isjson_call(node):
        return None
    return node


def _fold_clustered_constraints(node: exp.Expression) -> exp.Expression:
    """`PRIMARY KEY {CLUSTERED|NONCLUSTERED} (cols)` / `UNIQUE {CLUSTERED|NONCLUSTERED} (cols)`
    → PG `PRIMARY KEY (cols)` / `UNIQUE (cols)`.

    SQL Server's CLUSTERED/NONCLUSTERED qualifier parses into a sibling
    Clustered/NonClusteredColumnConstraint that holds the columns; PG has no such qualifier, so
    fold the columns into the PK/UNIQUE and drop the qualifier. BOTH qualifiers must be handled
    for BOTH constraint kinds: sqlglot folds PK+CLUSTERED and UNIQUE+NONCLUSTERED on its own, but
    leaks the cross pairs — PK+NONCLUSTERED emits the invalid `PRIMARY KEY, NONCLUSTERED (cols)`
    (spurious comma) and UNIQUE+CLUSTERED keeps the CLUSTERED keyword. Treat the two qualifier
    node types identically so all four combinations fold.
    """
    _QUALIFIER = (exp.ClusteredColumnConstraint, exp.NonClusteredColumnConstraint)

    def cols_of(qualifier):
        return [o.this if isinstance(o, exp.Ordered) else o for o in (qualifier.this or [])]

    # PK {CLUSTERED|NONCLUSTERED}: PrimaryKeyColumnConstraint + a qualifier node are siblings.
    if isinstance(node, exp.Constraint):
        exprs = node.args.get("expressions") or []
        qualifier = next((e for e in exprs if isinstance(e, _QUALIFIER)), None)
        if qualifier is not None and any(isinstance(e, exp.PrimaryKeyColumnConstraint) for e in exprs):
            node.set("expressions", [exp.PrimaryKey(expressions=cols_of(qualifier))])
        return node

    # UNIQUE {CLUSTERED|NONCLUSTERED}: UniqueColumnConstraint wraps the qualifier holding the cols.
    if isinstance(node, exp.UniqueColumnConstraint) and isinstance(node.this, _QUALIFIER):
        node.set("this", exp.Schema(expressions=cols_of(node.this)))
    return node


def _split_multi_add_constraint(node: exp.Expression) -> exp.Expression:
    """`ALTER TABLE t ADD CONSTRAINT a ..., CONSTRAINT b ...` → one `ADD` per constraint.

    T-SQL lets a single `ADD` govern a comma-separated constraint list; PG requires `ADD`
    before EACH action in a multi-action ALTER. sqlglot parses the list into ONE
    AddConstraint holding N Constraint children and emits one `ADD` + comma list — PG rejects
    the trailing bare `CONSTRAINT` with `syntax error at or near "CONSTRAINT"`, a SILENT
    invalid emission (no unhandled). Split into one AddConstraint per constraint so the
    generator repeats `ADD`. (sqlglot already repeats `ADD` for multiple ADD COLUMN actions;
    only the constraint list leaks. Real occurrences: v5.49 Compaction two CHECKs on
    AIAgentType, v5.24 KnowledgeHub CHECK + FK on Tag.)
    """
    if not isinstance(node, exp.Alter):
        return node
    actions = node.args.get("actions") or []
    new_actions = []
    changed = False
    for action in actions:
        exprs = action.args.get("expressions") if isinstance(action, exp.AddConstraint) else None
        if exprs and len(exprs) > 1:
            new_actions.extend(exp.AddConstraint(expressions=[e.copy()]) for e in exprs)
            changed = True
        else:
            new_actions.append(action)
    if changed:
        node.set("actions", new_actions)
    return node


def _sanitize_nested_comments(node: exp.Expression) -> exp.Expression:
    """Neutralize `/*` and `*/` inside a node's attached comment text.

    sqlglot relocates T-SQL `--` line comments into inline `/* ... */` block comments on AST
    nodes. PostgreSQL block comments NEST, so a comment body containing `/*` (e.g. `image/*`)
    opens a nested comment and one containing `*/` closes early — either yields
    `unterminated /* comment` and aborts the whole file. sqlglot 30.x sanitizes this at emit,
    but the committed pin (27.18) emits comment text VERBATIM — a version-skew invalid
    emission. Insert a space to break the sequence (identical to sqlglot 30's own behavior, so
    the emitted SQL matches across versions). Comment text only — never touches SQL.
    """
    if node.comments:
        node.comments = [c.replace("/*", "/ *").replace("*/", "* /") for c in node.comments]
    return node


def _column_fk_to_reference(node: exp.Expression) -> exp.Expression:
    """Column-level `CONSTRAINT fk FOREIGN KEY REFERENCES t(c)` → bare `REFERENCES t(c)`.

    T-SQL allows the `FOREIGN KEY` keyword on an inline (column) FK constraint; PG does
    not — a column constraint is just `REFERENCES`. sqlglot parses this into a
    ColumnConstraint whose kind is ForeignKey(reference=Reference(...)) and the Postgres
    generator keeps the `FOREIGN KEY` token, producing `syntax error at or near "FOREIGN"`
    that aborts the whole `ALTER TABLE ... ADD` (losing every column in the statement).
    Replace the ForeignKey kind with its inner Reference so PG sees a valid column FK.
    """
    if isinstance(node, exp.ColumnConstraint) and isinstance(node.kind, exp.ForeignKey):
        ref = node.kind.args.get("reference")
        if ref is not None:
            node.set("kind", ref)
    return node


def _fix_misparsed_table_constraint(node: exp.Expression) -> exp.Expression:
    """A table-level `CONSTRAINT name CHECK(...)` listed inside a T-SQL multi-item
    `ALTER TABLE ADD col1, col2, CONSTRAINT ... CHECK(...)` is mis-parsed by sqlglot
    as a column named "CONSTRAINT" with a user-defined type (the constraint name),
    e.g. `ADD COLUMN "CONSTRAINT" CK_x CHECK(...)` → PG `type "ck_x" does not exist`,
    aborting the whole ADD. Rebuild it as a proper `ADD CONSTRAINT name <kind>`.
    """
    if (isinstance(node, exp.ColumnDef)
            and isinstance(node.this, exp.Identifier)
            and node.this.name.upper() == "CONSTRAINT"
            and node.kind is not None
            and node.kind.this == exp.DataType.Type.USERDEFINED):
        cname = node.kind.args.get("kind")
        name_ident = exp.to_identifier(cname.name if isinstance(cname, exp.Expression) else str(cname))
        kinds = [c.kind for c in node.constraints if isinstance(c, exp.ColumnConstraint) and c.kind is not None]
        if kinds:
            return exp.AddConstraint(expressions=[exp.Constraint(this=name_ident, expressions=kinds)])
    return node


def _rewrite_boolean_defaults(node: exp.Expression) -> exp.Expression:
    """A BIT column defaulting to 1/0 becomes a BOOLEAN defaulting to TRUE/FALSE.

    SQL Server wraps defaults in parens (`DEFAULT ((1))`), so unwrap before checking.
    """
    if isinstance(node, exp.ColumnDef) and node.kind and node.kind.this == exp.DataType.Type.BIT:
        for constraint in node.constraints:
            ck = constraint.kind
            if not isinstance(ck, exp.DefaultColumnConstraint):
                continue
            val = ck.this
            while isinstance(val, exp.Paren):
                val = val.this
            if isinstance(val, exp.Literal) and not val.is_string and val.name in ("0", "1"):
                ck.set("this", exp.true() if val.name == "1" else exp.false())
    return node


def _strip_default_constraint_names(node: exp.Expression) -> exp.Expression:
    """T-SQL permits a NAME on a column default (`CONSTRAINT [DF_x] DEFAULT (75)`); PG does
    NOT — it errors at `CONSTRAINT`. Strip the name from a DEFAULT column-constraint, leaving
    a bare unnamed `DEFAULT (75)` (issue #3252 RC3, the inline-column form; the standalone
    `ADD CONSTRAINT ... DEFAULT ... FOR col` form is handled by _transpile_default_constraint).
    Named CHECK/FK/UNIQUE column constraints are valid PG and are left untouched."""
    if isinstance(node, exp.ColumnConstraint) and isinstance(node.kind, exp.DefaultColumnConstraint) \
            and node.args.get("this") is not None:
        node.set("this", None)
    return node


# `GO` is a batch separator (SSMS/sqlcmd tooling), not SQL — split on it before parsing.
# Use horizontal whitespace `[ \t]*` and anchored `(?:;[ \t]*)?` so multi-line blank runs
# never backtrack quadratically across newlines (#6479).
_GO_SPLIT = _re.compile(r"(?im)^[ \t]*GO[ \t]*(?:;[ \t]*)?\r?$")


def _first_keyword(text: str) -> str:
    """A short label for an unhandled passthrough statement (for reporting)."""
    m = _re.search(r"[A-Za-z_][A-Za-z0-9_]*", text)
    token = m.group(0).upper() if m else "?"
    low = text.lower()
    if "sp_addextendedproperty" in low:
        return "sp_addextendedproperty"
    if "sp_updateextendedproperty" in low:
        return "sp_updateextendedproperty"
    if token in ("IF", "BEGIN", "DECLARE", "PRINT", "EXEC", "EXECUTE", "WHILE"):
        return token
    return token


# --- Fixed-shape T-SQL envelopes that sqlglot cannot parse -------------------
# These are not arbitrary procedural SQL — they are CodeGen/hand templates with a
# fixed shape. We recognize the envelope structurally and transpile the real SQL
# *inside* it (predicates, INSERT bodies, descriptions) through the AST dialect.

# CodeGen object naming convention — MUST mirror MigrationStatementSplitter.CODEGEN_NAME exactly:
# views (vw*), the CRUD/recompile sprocs, fn* functions, and the CodeGen triggers trgUpdate/
# trgCreate/trgDelete — all regenerated by `mj codegen`, so their extended-property comments are
# skipped (the object itself is dropped). Bare `trg` was REMOVED in RC2 (issue #3252): it matched
# EVERY trigger name, so a HAND-written trigger (e.g. trgConversationDetail_AssignSequence) was
# misclassified as CodeGen and its comment silently skipped. The two classifiers must not drift —
# a `trg*` object that isn't trgUpdate/trgCreate/trgDelete is hand-authored, kept, and reported.
_CODEGEN_OBJECT_NAME = _re.compile(r"^(spCreate|spUpdate|spDelete|spRecompile|vw|fn|trgUpdate|trgCreate|trgDelete)", _re.IGNORECASE)

# EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'...', ... ;
# sp_updateextendedproperty takes the same arguments and maps to the same COMMENT ON, since
# PostgreSQL's COMMENT ON overwrites an existing comment.
# The terminating `;` must be the one OUTSIDE the quoted args — description @values
# routinely contain semicolons ("applies to all apps; when set, …"). A naive `.*?;`
# cuts at the first in-string semicolon, corrupting this and every later envelope
# boundary. Match args as a run of (whole single-quoted string | non-quote/non-`;` char).
# An escaped quote (`''`) is read as one string closing and the next opening: the boundary
# is the same, and there is only one way to match, so a value full of `''` can't backtrack
# exponentially.
# The terminator itself is optional when the EXEC is the last statement of its chunk
# (end-of-input, a GO separator, or the END of a surrounding BEGIN block) — T-SQL does
# not require it, and a missing `;` must not skip the comment. Args are lazy so the
# match stops at the first such boundary rather than swallowing following statements.
# O(1) terminator lookahead avoids `\s*` re-scanning at every character step (#6479).
_SP_EXTPROP = _re.compile(
    r"EXEC(?:UTE)?\s+sp_(?:add|update)extendedproperty\b(?P<args>(?:'[^']*'|[^';])*?)"
    r"(?:;|(?=\Z|\b(?:GO|END)\b))",
    _re.IGNORECASE | _re.DOTALL,
)
# IF [NOT] EXISTS (<select>) BEGIN <body> END  — the idempotency wrapper.
# Recognized by a scanner, not a regex: the body must terminate at the END that matches
# the block's BEGIN, counting BEGIN/CASE nesting and skipping strings/comments/bracketed
# identifiers — a regex stopping at any `\bEND\b` truncates on `CASE … END` (or the word
# END inside a literal) and the leftover tail corrupts neighboring statements.
_IF_EXISTS_HEAD = _re.compile(r"\bIF\s+(?P<neg>NOT\s+)?EXISTS\s*\(", _re.IGNORECASE)
_WORD = _re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def _scan_atom(s: str, i: int) -> int:
    """If s[i] opens a string / comment / bracketed or quoted identifier, return the index
    just past it; otherwise return i unchanged (plain code character)."""
    c = s[i]
    if c == "'":
        i += 1
        n = len(s)
        while i < n:
            if s[i] == "'":
                if i + 1 < n and s[i + 1] == "'":  # escaped '' inside string
                    i += 2
                    continue
                return i + 1
            i += 1
        return n
    if c == "-" and s.startswith("--", i):
        j = s.find("\n", i)
        return len(s) if j < 0 else j + 1
    if c == "/" and s.startswith("/*", i):
        j = s.find("*/", i)
        return len(s) if j < 0 else j + 2
    if c == "[":
        j = s.find("]", i)
        return len(s) if j < 0 else j + 1
    if c == '"':
        j = s.find('"', i + 1)
        return len(s) if j < 0 else j + 1
    return i


def _match_paren(s: str, i: int) -> int:
    """s[i] == '(' → index just past the matching ')' (atom-aware), or -1 if unbalanced."""
    depth = 0
    n = len(s)
    while i < n:
        j = _scan_atom(s, i)
        if j != i:
            i = j
            continue
        if s[i] == "(":
            depth += 1
        elif s[i] == ")":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return -1


def _peek_word(s: str, i: int) -> str:
    """Next word token at/after i (skipping whitespace/comments), uppercased; '' if none."""
    n = len(s)
    while i < n:
        j = _scan_atom(s, i)
        if j != i:
            i = j
            continue
        if s[i].isspace():
            i += 1
            continue
        m = _WORD.match(s, i)
        return m.group(0).upper() if m else ""
    return ""


def _match_block_end(s: str, i: int) -> tuple[int, int]:
    """From just after a block's BEGIN keyword, return (body_end, block_end): the start of
    the matching END token and the index just past it (plus an optional trailing `;`).
    BEGIN…END and CASE…END nest; BEGIN TRAN[SACTION] pairs with COMMIT, not END, so it
    does not count. Returns (-1, -1) when the block never terminates."""
    depth = 1
    n = len(s)
    while i < n:
        j = _scan_atom(s, i)
        if j != i:
            i = j
            continue
        m = _WORD.match(s, i)
        if not m:
            i += 1
            continue
        word = m.group(0).upper()
        if word == "BEGIN" and _peek_word(s, m.end()) not in ("TRAN", "TRANSACTION"):
            depth += 1
        elif word == "CASE":
            depth += 1
        elif word == "END":
            depth -= 1
            if depth == 0:
                end = m.end()
                t = _re.compile(r"\s*;").match(s, end)
                return i, (t.end() if t else end)
        i = m.end()
    return -1, -1


class _IfExistsMatch:
    """Minimal re.Match-alike for _find_if_exists_begin results — start/end/group are
    the only members the batch walk and _transpile_if_exists_begin use."""
    __slots__ = ("_text", "_start", "_end", "_groups")

    def __init__(self, text: str, start: int, end: int, neg: str | None, cond: str, body: str):
        self._text, self._start, self._end = text, start, end
        self._groups = {"neg": neg, "cond": cond, "body": body}

    def start(self) -> int:
        return self._start

    def end(self) -> int:
        return self._end

    def group(self, key: str | int = 0) -> str | None:
        return self._text[self._start:self._end] if key == 0 else self._groups[key]


def _scan_block_less_body(text: str, i: int) -> tuple[int, bool]:
    """From i (start of a block-less IF's single governed statement), scan atom-aware to the
    statement's terminating top-level ';'. Returns (end, is_if_else):
      - end: index just past ';' (or at a top-level ELSE, or len(text) if it runs to the end).
      - is_if_else: True when a top-level ELSE (outside any CASE…END) is reached before ';'
        — i.e. this is an IF … ELSE, which we don't model and must NOT capture.
    CASE…END nesting is tracked so a CASE-expression ELSE does not falsely trip the bail."""
    n = len(text)
    case_depth = 0
    while i < n:
        j = _scan_atom(text, i)
        if j != i:
            i = j
            continue
        w = _WORD.match(text, i)
        if w:
            kw = w.group(0).upper()
            if kw == "CASE":
                case_depth += 1
            elif kw == "END" and case_depth > 0:
                case_depth -= 1
            elif kw == "ELSE" and case_depth == 0:
                return i, True
            i = w.end()
            continue
        if text[i] == ";":
            return i + 1, False
        i += 1
    return n, False


def _next_keyword(text: str, i: int) -> str:
    """The next SQL word at/after i, skipping whitespace and comments, uppercased ('' if none)."""
    n = len(text)
    while i < n:
        if text[i].isspace():
            i += 1
            continue
        j = _scan_atom(text, i)
        if j != i and text[i] in ("-", "/"):  # comments
            i = j
            continue
        break
    m = _WORD.match(text, i)
    return m.group(0).upper() if m else ""


def _next_keyword_pos(text: str, i: int) -> int:
    """Index of the next SQL word at/after i, skipping whitespace and comments (n if none)."""
    n = len(text)
    while i < n:
        if text[i].isspace():
            i += 1
            continue
        j = _scan_atom(text, i)
        if j != i and text[i] in ("-", "/"):
            i = j
            continue
        break
    return i


def _has_code_word(text: str, word: str) -> bool:
    """True when `word` appears as a standalone SQL keyword OUTSIDE strings / comments /
    bracketed identifiers (atom-aware scan)."""
    target = word.upper()
    i, n = 0, len(text)
    while i < n:
        j = _scan_atom(text, i)
        if j != i:
            i = j
            continue
        m = _WORD.match(text, i)
        if m:
            if m.group(0).upper() == target:
                return True
            i = m.end()
            continue
        i += 1
    return False


# ── Routine envelope (issue #3252 heavy smoke — the routine-body containment fix) ──────
# A hand-written CREATE PROCEDURE/FUNCTION/TRIGGER must be absorbed WHOLE, from raw text,
# BEFORE any parsing: sqlglot (both the pinned 27.x and 30.x, in different ways) fragments
# routine bodies at inner `;` boundaries, letting body statements ESCAPE the routine gap —
# a body UPDATE then emits as top-level migration SQL (executing against the whole table at
# apply time), a dangling `END` emits as `END;` (which PostgreSQL parses as COMMIT — ending
# Flyway's migration transaction mid-flight), and cursor fragments emit as invalid PG.
# The envelope reports the whole routine as ONE gap and resumes after its balanced END.
_ROUTINE_HEAD = _re.compile(r"CREATE\s+(?:OR\s+ALTER\s+)?(?P<kind>PROC(?:EDURE)?|FUNCTION|TRIGGER)\b", _re.IGNORECASE)


class _RoutineMatch:
    """Minimal match-alike for a routine envelope (start/end/kind/snippet)."""
    __slots__ = ("_start", "_end", "kind", "snippet")

    def __init__(self, start: int, end: int, kind: str, snippet: str):
        self._start, self._end, self.kind, self.snippet = start, end, kind, snippet

    def start(self) -> int:
        return self._start

    def end(self) -> int:
        return self._end


def _find_routine_envelope(text: str, pos: int = 0) -> _RoutineMatch | None:
    """Find the next hand-routine header at a CODE position (never inside a string literal —
    baseline metadata seeds embed 'CREATE PROCEDURE' in prompt-template strings) and span it
    to its balanced `AS BEGIN … END` end. A body with no `AS BEGIN` (block-less T-SQL proc
    body) absorbs the rest of the chunk — per T-SQL semantics the body IS the rest of the
    batch. Returns None when no routine head exists at/after pos."""
    i, n = pos, len(text)
    while i < n:
        j = _scan_atom(text, i)
        if j != i:
            i = j
            continue
        if text[i] not in ("C", "c"):
            i += 1
            continue
        m = _ROUTINE_HEAD.match(text, i)
        if not m:
            i += 1
            continue
        end = _routine_body_end(text, m.end())
        kind = m.group("kind").upper()
        kind = "PROCEDURE" if kind == "PROC" else kind
        snippet = " ".join(text[m.start():m.start() + 120].split())[:80]
        return _RoutineMatch(m.start(), end, kind, snippet)
    return None


def _routine_body_end(text: str, head_end: int) -> int:
    """From just after a routine header, find the index past the body's balanced END.
    Looks for the first `AS` whose next keyword is `BEGIN` (skipping `@p AS INT` param
    forms, whose next word is a type, not BEGIN); no such `AS BEGIN` → the body is
    block-less and runs to the end of the chunk (T-SQL batch semantics)."""
    i, n = head_end, len(text)
    while i < n:
        j = _scan_atom(text, i)
        if j != i:
            i = j
            continue
        w = _WORD.match(text, i)
        if not w:
            i += 1
            continue
        if w.group(0).upper() == "AS" and _next_keyword(text, w.end()) == "BEGIN":
            k = _next_keyword_pos(text, w.end())          # start of BEGIN
            bw = _WORD.match(text, k)                     # the BEGIN word
            _, block_end = _match_block_end(text, bw.end())
            return block_end if block_end >= 0 else n     # unterminated → absorb rest
        i = w.end()
    return n


def _atom_masked_spans(text: str) -> list[tuple[int, int]]:
    """(start, end) spans of `text` occupied by a string literal, comment, or quoted/bracketed
    identifier — everything `_scan_atom` skips as a non-code atom. A regex head that STARTS
    inside one of these is not real SQL (e.g. the phrase `IF EXISTS (SELECT ...)` mentioned in a
    seeded template/prompt body or an example-SQL literal) and must never be mistaken for a
    statement head — doing so shattered the surrounding INSERT and fabricated a live DO-block
    (issue #3252 RC1/RC2 regression). Spans are returned sorted and non-overlapping."""
    spans: list[tuple[int, int]] = []
    i, n = 0, len(text)
    while i < n:
        j = _scan_atom(text, i)
        if j != i:
            spans.append((i, j))
            i = j
        else:
            i += 1
    return spans


def _pos_in_spans(pos: int, spans: list[tuple[int, int]]) -> bool:
    """O(log K) membership check for sorted, non-overlapping masked spans (M28)."""
    if not spans:
        return False
    idx = _bisect.bisect_right(spans, (pos, float("inf"))) - 1
    return idx >= 0 and spans[idx][0] <= pos < spans[idx][1]


def _find_if_exists_begin(
    text: str,
    pos: int = 0,
    masked: list[tuple[int, int]] | None = None,
) -> _IfExistsMatch | None:
    """Find the next `IF [NOT] EXISTS (<select>) BEGIN <body> END` block — OR the block-less
    `IF [NOT] EXISTS (<select>) <single-statement>;` form (issue #3252 RC1) — at/after pos.
    Reuses precomputed `masked` spans when provided to keep scanning O(N) (M28)."""
    spans = masked if masked is not None else _atom_masked_spans(text)
    for head in _IF_EXISTS_HEAD.finditer(text, pos):
        if _pos_in_spans(head.start(), spans):
            continue  # the phrase lives inside a string literal / comment — not a statement
        cond_close = _match_paren(text, head.end() - 1)
        if cond_close < 0:
            continue
        cond = text[head.end():cond_close - 1]
        if not _re.match(r"\s*SELECT\b", _strip_leading_sql_comments(cond), _re.IGNORECASE):
            continue
        # Skip whitespace/comments after the condition to the first real token.
        i, n = cond_close, len(text)
        while i < n:
            if text[i].isspace():
                i += 1
                continue
            j = _scan_atom(text, i)
            if j != i and text[i] in ("-", "/"):  # comments only; anything else breaks the shape
                i = j
                continue
            break
        m = _WORD.match(text, i)
        if m and m.group(0).upper() == "BEGIN":
            body_end, block_end = _match_block_end(text, m.end())
            if body_end < 0:
                continue
            return _IfExistsMatch(text, head.start(), block_end, head.group("neg"), cond, text[m.end():body_end])
        # Block-less form: capture the single governed statement (to its terminating ';').
        # IF/ELSE is not modeled — bail so it falls to the plain path, where the 1b If/IfBlock
        # guard reports it and never silently drops it. Detect ELSE both mid-statement (the
        # governed statement has no trailing ';' before ELSE) and after a terminating ';'.
        if not m or m.group(0).upper() in ("ELSE", "END"):
            continue
        stmt_end, is_if_else = _scan_block_less_body(text, i)
        if is_if_else or _next_keyword(text, stmt_end) == "ELSE":
            continue
        return _IfExistsMatch(text, head.start(), stmt_end, head.group("neg"), cond, text[i:stmt_end])
    return None


_IF_OBJECT_ID_HEAD = _re.compile(
    r"\bIF\s+OBJECT_ID\s*\(\s*N?'(?P<obj>[^']+)'\s*(?:,\s*N?'(?P<type>[A-Za-z]+)'\s*)?\)\s*IS\s+NOT\s+NULL\b",
    _re.IGNORECASE,
)


class _IfObjectIdDclMatch:
    """Minimal match-alike for `IF OBJECT_ID(...) IS NOT NULL` guarding GRANT/REVOKE statements."""
    __slots__ = ("_text", "_start", "_end", "obj", "obj_type", "body")

    def __init__(self, text: str, start: int, end: int, obj: str, obj_type: str, body: str):
        self._text, self._start, self._end = text, start, end
        self.obj, self.obj_type, self.body = obj, obj_type, body

    def start(self) -> int:
        return self._start

    def end(self) -> int:
        return self._end

    def group(self, key: int = 0) -> str:
        return self._text[self._start:self._end]


def _is_pure_dcl_body(body: str) -> bool:
    """True when `body` contains at least one statement and every statement is GRANT or REVOKE."""
    stmts = [
        _strip_leading_sql_comments(s).strip(" \t\r\n;")
        for s in _split_top_level_statements(body)
    ]
    stmts = [s for s in stmts if s]
    return bool(stmts) and all(_re.match(r"^(?:GRANT|REVOKE)\b", s, _re.IGNORECASE) for s in stmts)


def _find_if_object_id_dcl(
    text: str,
    pos: int = 0,
    masked: list[tuple[int, int]] | None = None,
) -> _IfObjectIdDclMatch | None:
    """Find the next `IF OBJECT_ID('schema.name', 'U'|'V'|'P') IS NOT NULL` block guarding
    pure GRANT/REVOKE statements at/after pos. Reuses precomputed `masked` spans (M28)."""
    spans = masked if masked is not None else _atom_masked_spans(text)
    for head in _IF_OBJECT_ID_HEAD.finditer(text, pos):
        if _pos_in_spans(head.start(), spans):
            continue
        obj_type = (head.group("type") or "").strip().upper()
        if obj_type not in ("", "U", "V", "P", "FN", "TF", "IF", "PC"):
            continue
        i, n = head.end(), len(text)
        while i < n:
            if text[i].isspace():
                i += 1
                continue
            j = _scan_atom(text, i)
            if j != i and text[i] in ("-", "/"):
                i = j
                continue
            break
        m = _WORD.match(text, i)
        if m and m.group(0).upper() == "BEGIN":
            body_end, block_end = _match_block_end(text, m.end())
            if body_end < 0:
                continue
            body = text[m.end():body_end]
            if not _is_pure_dcl_body(body):
                continue
            # Consume optional trailing semicolon after END.
            k = block_end
            while k < n and text[k].isspace():
                k += 1
            if k < n and text[k] == ";":
                block_end = k + 1
            return _IfObjectIdDclMatch(text, head.start(), block_end, head.group("obj"), obj_type, body)
        if not m or m.group(0).upper() not in ("GRANT", "REVOKE"):
            continue
        stmt_end, is_if_else = _scan_block_less_body(text, i)
        if is_if_else or _next_keyword(text, stmt_end) == "ELSE":
            continue
        body = text[i:stmt_end]
        if not _is_pure_dcl_body(body):
            continue
        return _IfObjectIdDclMatch(text, head.start(), stmt_end, head.group("obj"), obj_type, body)
    return None


def _unquote_tsql_string(val: str) -> str:
    """N'foo''bar' / 'foo''bar' → foo'bar (T-SQL string literal to raw text)."""
    val = val.strip()
    if val[:1] in ("N", "n") and val[1:2] == "'":
        val = val[1:]
    if val.startswith("'") and val.endswith("'"):
        val = val[1:-1]
    return val.replace("''", "'")


def _pg_string(raw: str) -> str:
    """Raw text → PG single-quoted literal (escape embedded quotes)."""
    return "'" + raw.replace("'", "''") + "'"


def _extprop_arg(args: str, name: str) -> str | None:
    m = _re.search(r"@" + name + r"\s*=\s*(N?'(?:[^']|'')*')", args, _re.IGNORECASE)
    return _unquote_tsql_string(m.group(1)) if m else None


def _extprop_positional(args: str) -> dict | None:
    """Parse positional sp_addextendedproperty args: name, value, l0type, l0name, l1type, l1name[, l2type, l2name]."""
    vals = [_unquote_tsql_string(m.group(1)) for m in _re.finditer(r"(N?'(?:[^']|'')*')", args)]
    if len(vals) < 6:
        return None
    d = {"name": vals[0], "value": vals[1], "level0name": vals[3], "level1name": vals[5]}
    if len(vals) >= 8:
        d["level2type"], d["level2name"] = vals[6], vals[7]
    return d


def _transpile_sp_addextendedproperty(args: str) -> str | None:
    """EXEC sp_addextendedproperty(MS_Description) → COMMENT ON COLUMN/TABLE. Handles named and positional forms."""
    # Named form (@name=N'…'); fall back to positional (N'MS_Description', N'…', …).
    if _extprop_arg(args, "name") is not None:
        get = lambda k: _extprop_arg(args, k)  # noqa: E731
    else:
        p = _extprop_positional(args)
        if p is None:
            return None
        get = lambda k: p.get(k)  # noqa: E731

    if (get("name") or "").upper() != "MS_DESCRIPTION":
        return None
    value = get("value")
    schema = get("level0name") or FLYWAY_MACRO
    table = get("level1name")
    col = get("level2name")
    col_type = (get("level2type") or ("COLUMN" if col else "")).upper()
    if value is None or not table:
        return None
    # Comments on CodeGen objects (views vw*, sprocs spCreate/spUpdate/spDelete/spRecompile,
    # functions fn*, triggers trg*) are regenerated by `mj codegen` — and the object doesn't
    # exist at apply time (it's dropped), so a COMMENT ON would fail "relation does not exist".
    # Skip them; CodeGen re-emits the object and its description.
    if _CODEGEN_OBJECT_NAME.match(table):
        return ""
    if col and col_type == "COLUMN":
        return f'COMMENT ON COLUMN {schema}."{table}"."{col}" IS {_pg_string(value)};'
    return f'COMMENT ON TABLE {schema}."{table}" IS {_pg_string(value)};'


# T-SQL emits column defaults as standalone constraint statements that sqlglot
# CANNOT parse (it falls back to an opaque exp.Command and the default is lost):
#     ALTER TABLE [t] ADD CONSTRAINT [DF_…] DEFAULT (<expr>) FOR [col];
# These carry ~all of MJ's column defaults (969 newsequentialid() ID defaults alone),
# so dropping them leaves the PG schema without them and breaks seed INSERTs that omit
# a defaulted column (e.g. ApplicationEntity rows relying on the ID default). Recognize
# the fixed shape on raw text and emit the PG form: `ALTER TABLE t ALTER COLUMN "col"
# SET DEFAULT <expr>` — the same "structural envelope" approach used for
# sp_addextendedproperty / IF EXISTS BEGIN. The trailing `;` is optional because
# sqlglot's Command node text drops it.
# Structured table-ref pattern shared by regex-envelope DDL matchers — avoids `.+?` backtracking
# over whitespace runs on non-matching inputs (#6479).
_TABLE_REF_RE = r"(?:\[[^\]]+\]|\"[^\"]+\"|[^\s.,;]+)(?:\s*\.\s*(?:\[[^\]]+\]|\"[^\"]+\"|[^\s.,;]+))*"

_DEFAULT_CONSTRAINT = _re.compile(
    r"^\s*ALTER\s+TABLE\s+(?P<tbl>" + _TABLE_REF_RE + r")\s+ADD\s+CONSTRAINT\s+(?:\[[^\]]+\]|\"[^\"]+\"|\S+)\s+"
    r"DEFAULT\s+(?P<expr>\S.*?)(?<=\S)\s+FOR\s+(?P<col>\[[^\]]+\]|\"[^\"]+\"|\w+)\s*(?:;\s*)?$",
    _re.IGNORECASE | _re.DOTALL,
)
# Identifier tokens inside a table reference: bracketed, double-quoted, a raw schema
# macro (exact or composed with a word suffix, e.g. `${mjSchema}_BizAppsCommon`), or a
# bare identifier (which also takes word-character sentinels whole, exact or composed).
_IDENT_TOKEN = _re.compile(
    r'\[[^\]]+\]|"[^"]+"'
    + r'|' + _re.escape(FLYWAY_MACRO) + r'[A-Za-z0-9_]*'
    + r'|' + _re.escape(MJ_SCHEMA_MACRO) + r'[A-Za-z0-9_]*'
    + r'|[A-Za-z_]\w*'
)


def _ident_token_to_pg(tok: str, qualifier: bool = True) -> str:
    """One identifier token → PG form. `[x]`/`"x"`/`x` → `"x"`; exact schema macro/sentinel (or
    composed macro/sentinel in a schema `qualifier` slot) → unquoted macro."""
    name = tok.strip()
    if name.startswith("[") and name.endswith("]"):
        name = name[1:-1]
    elif name.startswith('"') and name.endswith('"'):
        name = name[1:-1]
    restored = _macro_ident(name)
    if restored is not None and (qualifier or _is_exact_macro(name)):
        return restored
    return f'"{name}"'


def _emit_table_ref(tbl_raw: str) -> str:
    """`[__mj].[X]` → `"__mj"."X"`; `${flyway:defaultSchema}.[X]` → `${flyway:defaultSchema}."X"`.
    Only non-final tokens are qualifiers so a composed object name stays quoted."""
    toks = _IDENT_TOKEN.findall(tbl_raw)
    return ".".join(_ident_token_to_pg(t, i < len(toks) - 1) for i, t in enumerate(toks)) if toks else tbl_raw.strip()


def _balanced_parens(s: str) -> bool:
    """True if every paren in s closes before the end (i.e. the whole string is one group)."""
    depth = 0
    for i, c in enumerate(s):
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if depth == 0 and i != len(s) - 1:
                return False
    return depth == 0


def _convert_default_expr(expr_raw: str, table: str, col: str, schema: str = "") -> str:
    """Convert a T-SQL DEFAULT expression to PG. Unwraps SS's `((…))` wrapping, maps
    BIT 1/0 → TRUE/FALSE (via the schema-aware bit registry), and routes the rest through
    the AST (newsequentialid()→gen_random_uuid(), getutcdate()→now(), N'…'→'…')."""
    e = expr_raw.strip().rstrip(";").strip()
    while len(e) >= 2 and e[0] == "(" and e[-1] == ")" and _balanced_parens(e):
        e = e[1:-1].strip()
    if table and _col_bool_status(schema, table, col) is True and e in ("0", "1"):
        return "TRUE" if e == "1" else "FALSE"
    try:
        node = sqlglot.parse_one(_protect_schema_macros(e), read="tsql")
        node = node.transform(_strip_national).transform(_rewrite_functions)
        return node.sql(dialect=MJPostgres, identify=True)
    except Exception:  # noqa: BLE001 — fall back to the raw expr (still valid for simple literals)
        return e


def _strip_leading_sql_comments(s: str) -> str:
    """Drop leading `--` / `/* */` comments. sqlglot attaches a preceding comment to the
    statement node, so a Command's text can be `/* note */ ALTER …` — which defeats a
    `^ALTER` anchor. The comment is non-essential metadata; drop it for matching/emit."""
    s = s.strip()
    while True:
        if s.startswith("--"):
            nl = s.find("\n")
            s = ("" if nl < 0 else s[nl + 1:]).lstrip()
        elif s.startswith("/*"):
            end = s.find("*/")
            s = ("" if end < 0 else s[end + 2:]).lstrip()
        else:
            return s


def _transpile_default_constraint(txt: str) -> str | None:
    """`ALTER TABLE t ADD CONSTRAINT df DEFAULT (expr) FOR [col]` → PG `ALTER COLUMN SET DEFAULT`.
    Returns None if txt isn't a standalone default constraint."""
    m = _DEFAULT_CONSTRAINT.match(txt.strip())
    if not m:
        return None
    col = m.group("col").strip().strip('[]"')
    sname, tname = _parse_table_ref_parts(m.group("tbl"))
    expr = _convert_default_expr(m.group("expr"), tname, col, sname)
    return f'ALTER TABLE {_emit_table_ref(m.group("tbl"))} ALTER COLUMN "{col}" SET DEFAULT {expr}'


# T-SQL `ALTER TABLE t ALTER COLUMN c <type> [NOT NULL|NULL]` — also unparseable by
# sqlglot (→ opaque Command). PG splits this into a TYPE change and a separate
# nullability action: `ALTER COLUMN c TYPE <pgtype>, ALTER COLUMN c SET/DROP NOT NULL`.
# Dropped silently today, so a post-baseline column type/nullability change would
# no-op; emit the PG form (reusing the dialect's type mapping).
_ALTER_COLUMN = _re.compile(
    r"^\s*ALTER\s+TABLE\s+(?P<tbl>" + _TABLE_REF_RE + r")\s+ALTER\s+COLUMN\s+(?P<col>\[[^\]]+\]|\"[^\"]+\"|\w+)\s+"
    r"(?P<rest>\S[^;]*?)(?<=\S)\s*(?:;\s*)?$",
    _re.IGNORECASE | _re.DOTALL,
)


# T-SQL `DROP INDEX [IF EXISTS] name ON table` (issue #5955). PostgreSQL has no `ON` clause: an
# index lives in its table's schema and is dropped by schema-qualified name. sqlglot 27.x cannot
# parse the T-SQL form (a parse-error gap) and 30.x passes it through as invalid PG; both now get
# the PG form. One index per statement — a comma list falls through to the existing gap.
_DROP_INDEX = _re.compile(
    r"^\s*DROP\s+INDEX\s+(?:IF\s+EXISTS\s+)?(?P<name>\[[^\]]+\]|\"[^\"]+\"|\w+)\s+ON\s+"
    r"(?P<tbl>" + _TABLE_REF_RE + r")\s*(?:;\s*)?$",
    _re.IGNORECASE | _re.DOTALL,
)


def _transpile_drop_index(txt: str) -> str | None:
    """`DROP INDEX ix ON s.t` → `DROP INDEX IF EXISTS "s"."ix"`. Returns None for any other shape."""
    m = _DROP_INDEX.match(_strip_leading_sql_comments(txt))
    if not m:
        return None
    schema_toks = _IDENT_TOKEN.findall(m.group("tbl"))[:-1]
    prefix = "".join(_ident_token_to_pg(t) + "." for t in schema_toks)
    name = m.group("name").strip('[]"')
    return f'DROP INDEX IF EXISTS {prefix}"{name}"'


# CodeGen's core metadata-refresh procs, which an Open App migration calls in its hand region
# (issue #5919). PostgreSQL has these functions (CodeGen's support objects or the core
# migrations), but with positional, differently named parameters, and the forms the core
# migrations install take only an EXCLUDED-schemas list.
# Of these, only spUpdateExistingEntityFieldsFromSchema and spDeleteUnneededEntityFields take an
# entity-ID list, as their second parameter in every installed form (`p_entityids`).
_CORE_REFRESH_PROCS = {
    "spupdateexistingentitiesfromschema": "spUpdateExistingEntitiesFromSchema",
    "spupdateexistingentityfieldsfromschema": "spUpdateExistingEntityFieldsFromSchema",
    "spsetdefaultcolumnwidthwhereneeded": "spSetDefaultColumnWidthWhereNeeded",
    "spupdateschemainfofromdatabase": "spUpdateSchemaInfoFromDatabase",
    "spdeleteunneededentityfields": "spDeleteUnneededEntityFields",
}
_CORE_REFRESH_PROCS_WITH_ENTITY_IDS = {"spUpdateExistingEntityFieldsFromSchema", "spDeleteUnneededEntityFields"}
_CORE_EXEC = _re.compile(
    r"^\s*EXEC(?:UTE)?\s+(?P<schema>\[[^\]]+\]|\"[^\"]+\"|\$\{[\w:]+\}|" + _re.escape(FLYWAY_SENTINEL) + r"|\w+)\s*\.\s*"
    r"(?P<proc>\[[^\]]+\]|\"[^\"]+\"|\w+)(?P<args>(?:\s+\S[\s\S]*?(?<=\S))?)\s*(?:;\s*)?$",
    _re.IGNORECASE,
)
_NAMED_ARG = _re.compile(r"^\s*@(?P<name>\w+)\s*=\s*(?P<value>N?'(?:[^']|'')*'|NULL)\s*$", _re.IGNORECASE)


def _core_schema_ref(tok: str) -> str:
    """Schema token of a core EXEC → PG: a `${…}` placeholder stays bare (substituted later)."""
    name = tok.strip().strip('[]"')
    restored = _macro_ident(name)
    if restored is not None:
        return restored
    if name.startswith("${"):
        return name
    return f'"{name}"'


def _split_exec_args(args: str) -> list[str] | None:
    """Split `@a='x', @b=N'y'` at top-level commas (outside string literals); None if unbalanced."""
    parts, cur, in_str = [], "", False
    for ch in args:
        if ch == "'":
            in_str = not in_str
        if ch == "," and not in_str:
            parts.append(cur)
            cur = ""
        else:
            cur += ch
    if in_str:
        return None
    if cur.strip():
        parts.append(cur)
    return parts


def _transpile_core_refresh_exec(txt: str) -> str | None:
    """`EXEC <core>.spUpdateExistingEntitiesFromSchema @ExcludedSchemaNames='…'[, @IncludedSchemaNames='…'][, @EntityIDs='…']`
    (and the other refresh procs in _CORE_REFRESH_PROCS) → a PG call (issue #5919).

    The PG functions are called positionally: first the excluded-schemas list, the one parameter
    every installed form has, then `@EntityIDs` for the two procs that take it. Dropping
    `@EntityIDs` would widen the call from the named entities to every entity in the schemas,
    which for spDeleteUnneededEntityFields deletes more than the source asked. `@IncludedSchemaNames`
    has no PG counterpart in the installed forms, so the call runs in a DO block that excludes, at
    apply time, every schema not named in the included list (decision pg.2). Returns None when this
    is not such a call, an argument is not understood, or `@EntityIDs` is given to a proc that has
    no such parameter; the caller then reports it.
    """
    m = _CORE_EXEC.match(_strip_leading_sql_comments(txt))
    if not m:
        return None
    proc = _CORE_REFRESH_PROCS.get(m.group("proc").strip('[]"').lower())
    if proc is None:
        return None
    raw_args = _split_exec_args(m.group("args") or "")
    if raw_args is None:
        return None
    named: dict[str, str | None] = {}
    for raw in raw_args:
        a = _NAMED_ARG.match(raw)
        if not a:
            return None
        key = a.group("name").lower()
        if key not in ("excludedschemanames", "includedschemanames", "entityids"):
            return None
        val = a.group("value")
        named[key] = None if val.upper() == "NULL" else _unquote_tsql_string(val)
    target = f'{_core_schema_ref(m.group("schema"))}."{proc}"'
    excluded = named.get("excludedschemanames")
    included = named.get("includedschemanames")
    extra = ""
    if named.get("entityids") is not None:
        if proc not in _CORE_REFRESH_PROCS_WITH_ENTITY_IDS:
            return None
        extra = ", " + _pg_string(named["entityids"])
    if not included:
        arg = "NULL" if excluded is None else _pg_string(excluded)
        return f"SELECT {target}({arg}{extra})"
    given = "''" if excluded is None else _pg_string(excluded)
    return (
        "DO $mj_refresh$\n"
        "DECLARE v_excluded TEXT;\n"
        "BEGIN\n"
        "  -- T-SQL passed an included-schemas list; the PG function takes only an excluded list, so\n"
        "  -- exclude every schema not in the included list, plus the excluded list as given.\n"
        "  SELECT concat_ws(',', NULLIF(" + given + ", ''), string_agg(nspname, ','))\n"
        "    INTO v_excluded\n"
        "    FROM pg_namespace\n"
        "   WHERE lower(nspname) <> ALL (string_to_array(lower(replace(" + _pg_string(included) + ", ' ', '')), ','));\n"
        f"  PERFORM {target}(v_excluded{extra});\n"
        "END $mj_refresh$"
    )


# `EXEC sp_refreshview '<schema>.<view>'` — CodeGen writes one after every column change to a view's
# table. PostgreSQL has no equivalent (a view's column list is fixed at CREATE), so the converter
# cannot carry it: it is reported as a named warning so the view is rebuilt by hand (issue #5649,
# decision pg.5), not dropped without a trace.
_SP_REFRESHVIEW = _re.compile(
    r"^\s*EXEC(?:UTE)?\s+(?:\[?sys\]?\.)?\[?sp_refreshview\]?\s+(?:@viewname\s*=\s*)?N?'(?P<view>[^']+)'\s*(?:;\s*)?$",
    _re.IGNORECASE,
)


def _refreshview_target(txt: str) -> str | None:
    """The view named by `EXEC sp_refreshview '<view>'`, or None for any other statement."""
    m = _SP_REFRESHVIEW.match(_strip_leading_sql_comments(txt))
    if not m:
        return None
    return _restore_schema_macros(m.group("view"))


def _alter_column_not_null_table(txt: str) -> str | None:
    """If `txt` is `ALTER TABLE <tbl> ALTER COLUMN <col> ... NOT NULL`, return the lowercased
    bare table name; otherwise None (#6538 item 2)."""
    m = _ALTER_COLUMN.match(txt.strip())
    if not m:
        return None
    if not _re.search(r"\bNOT\s+NULL\b", m.group("rest"), _re.IGNORECASE):
        return None
    toks = _IDENT_TOKEN.findall(m.group("tbl"))
    bare_tbl = toks[-1].strip().strip('[]"') if toks else m.group("tbl").strip().split(".")[-1].strip().strip('[]"')
    return bare_tbl.lower() if bare_tbl else None


def _transpile_alter_column(txt: str) -> str | None:
    """`ALTER TABLE t ALTER COLUMN c <type> [NOT NULL|NULL]` → PG TYPE change + nullability.
    Returns None if txt isn't an ALTER COLUMN (or its type can't be parsed)."""
    m = _ALTER_COLUMN.match(txt.strip())
    if not m:
        return None
    rest = m.group("rest").strip()
    try:
        node = sqlglot.parse_one(f"CREATE TABLE t (c {rest})", read="tsql")
        cd = node.find(exp.ColumnDef)
        if cd is None or cd.kind is None:
            return None
        pgtype = cd.kind.sql(dialect=MJPostgres, identify=True)
    except Exception:  # noqa: BLE001
        return None
    col = m.group("col").strip().strip('[]"')
    tbl_ref = _emit_table_ref(m.group("tbl"))
    # T-SQL: omitting the NULL/NOT NULL spec on ALTER COLUMN makes the column NULLable.
    if _re.search(r"\bNOT\s+NULL\b", rest, _re.IGNORECASE):
        nullability = f'ALTER COLUMN "{col}" SET NOT NULL'
    else:
        nullability = f'ALTER COLUMN "{col}" DROP NOT NULL'
    # Emit the TYPE change for every type — atomic ones included (an INT→BIGINT widening
    # must not vanish) — plus the nullability action. PG rejects an `ALTER … TYPE` (even a
    # no-op restate, which SS produces on every ALTER COLUMN) while a view depends on the
    # column, so drop dependent CodeGen views first (regenerated by `mj codegen`).
    actions = [f'ALTER COLUMN "{col}" TYPE {pgtype}', nullability]
    toks = _IDENT_TOKEN.findall(m.group("tbl"))
    bare_tbl = toks[-1].strip().strip('[]"') if toks else m.group("tbl").strip().split(".")[-1].strip().strip('[]"')
    schema = toks[-2].strip().strip('[]"') if len(toks) >= 2 else None
    return _drop_dependent_views_block(bare_tbl, col, schema=schema) + "\n" + f'ALTER TABLE {tbl_ref} ' + ", ".join(actions)


def _drop_column_prelude(stmt: exp.Expression) -> str:
    """For `ALTER TABLE t DROP COLUMN c`, the block that drops views depending on t.c first.
    PostgreSQL refuses to drop a column a view reads (SQL Server drops it and leaves the view
    stale); CodeGen regenerates the dropped views (#3345 item 3). Empty for any other statement."""
    if not isinstance(stmt, exp.Alter):
        return ""
    tbl = stmt.this
    if not isinstance(tbl, exp.Table):
        return ""
    schema = tbl.db or None
    blocks: list[str] = []
    for a in (stmt.args.get("actions") or []):
        if isinstance(a, exp.Drop) and (a.args.get("kind") or "").upper() == "COLUMN":
            for target in _drop_targets(a):
                if target.name:
                    blocks.append(_drop_dependent_views_block(tbl.name, target.name, schema=schema))
    return "\n".join(blocks)


def _drop_dependent_views_block(table: str, col: str, schema: str | None = None) -> str:
    """DO block that drops every view depending on <table>.<col> (CodeGen regenerates them).
    Deterministic and a no-op when nothing depends on the column. Filters `tc` by schema when
    provided and warns before CASCADE if any routine depends on the dropped view (#5835)."""
    tbl = table.replace("'", "''")
    cn = col.replace("'", "''")
    schema_filter = f" AND tc.relnamespace = to_regnamespace('{_guard_schema_ident(schema)}')" if schema else ""
    return (
        "DO $$\nDECLARE r RECORD;\n  dep RECORD;\nBEGIN\n"
        "  FOR r IN\n"
        "    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw, dv.oid AS vw_oid, dv.reltype AS vw_reltype\n"
        "    FROM pg_depend d\n"
        "    JOIN pg_rewrite rw ON rw.oid = d.objid\n"
        "    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'\n"
        "    JOIN pg_namespace ns ON ns.oid = dv.relnamespace\n"
        "    JOIN pg_class tc ON tc.oid = d.refobjid\n"
        "    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid\n"
        f"    WHERE tc.relname = '{tbl}' AND a.attname = '{cn}'{schema_filter}\n"
        "  LOOP\n"
        "    FOR dep IN\n"
        "      SELECT DISTINCT pn.nspname AS psch, p.proname AS pname\n"
        "      FROM pg_depend pd\n"
        "      JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass\n"
        "      JOIN pg_namespace pn ON pn.oid = p.pronamespace\n"
        "      WHERE pd.refobjid IN (r.vw_reltype, r.vw_oid)\n"
        "    LOOP\n"
        "      RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;\n"
        "    END LOOP;\n"
        "    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);\n"
        "  END LOOP;\nEND $$;"
    )


# EXEC sp_dropextendedproperty @name=N'MS_Description', … @level1name=…, @level2name=… ;
# Same envelope shape as sp_addextendedproperty but with NO @value (it removes a comment).
# Map to `COMMENT ON … IS NULL`; dropped today, so 7 stale column comments survive.
# Terminator semantics match _SP_EXTPROP (optional at chunk boundaries; O(1) lookahead, #6479).
_SP_DROPEXTPROP = _re.compile(
    r"EXEC(?:UTE)?\s+sp_dropextendedproperty\b(?P<args>(?:'[^']*'|[^';])*?)"
    r"(?:;|(?=\Z|\b(?:GO|END)\b))",
    _re.IGNORECASE | _re.DOTALL,
)


def _dropextprop_positional(args: str) -> dict | None:
    """Positional sp_dropextendedproperty args: name, l0type, l0name, l1type, l1name[, l2type, l2name] (no value)."""
    vals = [_unquote_tsql_string(m.group(1)) for m in _re.finditer(r"(N?'(?:[^']|'')*')", args)]
    if len(vals) < 5:
        return None
    d = {"name": vals[0], "level0name": vals[2], "level1name": vals[4]}
    if len(vals) >= 7:
        d["level2type"], d["level2name"] = vals[5], vals[6]
    return d


def _transpile_sp_dropextendedproperty(args: str) -> str | None:
    """EXEC sp_dropextendedproperty(MS_Description) → COMMENT ON COLUMN/TABLE … IS NULL."""
    if _extprop_arg(args, "name") is not None:
        get = lambda k: _extprop_arg(args, k)  # noqa: E731
    else:
        p = _dropextprop_positional(args)
        if p is None:
            return None
        get = lambda k: p.get(k)  # noqa: E731
    if (get("name") or "").upper() != "MS_DESCRIPTION":
        return None
    schema = get("level0name") or FLYWAY_MACRO
    table = get("level1name")
    col = get("level2name")
    col_type = (get("level2type") or ("COLUMN" if col else "")).upper()
    if not table:
        return None
    if _CODEGEN_OBJECT_NAME.match(table):  # CodeGen object — regenerated, skip
        return ""
    if col and col_type == "COLUMN":
        return f'COMMENT ON COLUMN {schema}."{table}"."{col}" IS NULL;'
    return f'COMMENT ON TABLE {schema}."{table}" IS NULL;'


def _split_top_level_statements(sql: str) -> list[str]:
    """Split SQL on top-level `;`, ignoring semicolons inside strings, `--`/`/* */` comments,
    `[bracketed]`/`"quoted"` identifiers, and BEGIN…END / CASE…END blocks (BEGIN TRAN pairs
    with COMMIT, not END, so it does not open a block). Used to (a) recover good statements
    when a whole-gap parse fails on one poison statement (a poison must not drop its neighbors)
    and (b) measure the true top-level statement count so a MERGED whole-parse — sqlglot 30.x
    absorbing the statement that FOLLOWS a block-less IF into the IF node (issue #3252 heavy
    smoke) — can be detected and re-split. Block-awareness keeps a legitimate multi-statement
    BEGIN…END intact instead of shattering it at its interior `;`."""
    out: list[str] = []
    buf: list[str] = []
    i, n, depth = 0, len(sql), 0
    while i < n:
        j = _scan_atom(sql, i)
        if j != i:  # string / comment / [bracketed] / "quoted" — copy verbatim
            buf.append(sql[i:j]); i = j; continue
        w = _WORD.match(sql, i)
        if w:
            kw = w.group(0).upper()
            if kw == "BEGIN" and _peek_word(sql, w.end()) not in ("TRAN", "TRANSACTION"):
                depth += 1
            elif kw == "CASE":
                depth += 1
            elif kw == "END" and depth > 0:
                depth -= 1
            buf.append(w.group(0)); i = w.end(); continue
        c = sql[i]
        if c == ";" and depth == 0:
            buf.append(";"); out.append("".join(buf)); buf = []; i += 1; continue
        buf.append(c); i += 1
    tail = "".join(buf)
    if tail.strip():
        out.append(tail)
    return out


def _has_sql_content(piece: str) -> bool:
    """True if `piece` holds any non-whitespace, non-comment SQL. Used to count REAL statements
    (a trailing comment-only or blank split fragment must not inflate the count and falsely
    trip the merged-whole-parse fallback)."""
    i, n = 0, len(piece)
    while i < n:
        c = piece[i]
        if c.isspace():
            i += 1; continue
        if c == "-" and piece.startswith("--", i):
            j = piece.find("\n", i); i = n if j < 0 else j + 1; continue
        if c == "/" and piece.startswith("/*", i):
            j = piece.find("*/", i); i = n if j < 0 else j + 2; continue
        return True
    return False


def _parse_resilient(protected: str) -> list[tuple[exp.Expression | None, str]]:
    """Parse a SQL chunk into (statement, raw_text) pairs. Fast path: one `sqlglot.parse`.
    Fall back to per-statement parsing in TWO cases, so no statement is lost:
      1. The whole-parse raised — a single unparseable statement must only drop itself, not
         the valid DDL around it (returns (None, raw) for the failures).
      2. The whole-parse SILENTLY MERGED statements — sqlglot 30.x absorbs the statement that
         follows a block-less `IF <cond> <stmt>` into the IF node, so an unconditional rider
         (e.g. an `ALTER … ADD CONSTRAINT` after an `IF @c … EXEC(…)` guard) neither emits nor
         is reported. Detected by comparing the whole-parse statement count against the
         block-aware top-level split: fewer statements than real `;`-delimited units means a
         merge happened. (27.x splits these correctly, so this is a no-op there.)
    Per-piece re-parsing restores the true statement boundaries in both cases."""
    pieces = [p for p in _split_top_level_statements(protected) if _has_sql_content(p)]
    try:
        fast = [s for s in sqlglot.parse(protected, read="tsql") if s is not None]
        if len(fast) >= len(pieces):  # no merge — trust the (faster) whole-parse
            return [(s, "") for s in fast]
    except Exception:  # noqa: BLE001
        pass
    results: list[tuple[exp.Expression | None, str]] = []
    for piece in pieces:
        try:
            for s in sqlglot.parse(piece, read="tsql"):
                if s is not None:
                    results.append((s, piece))
        except Exception:  # noqa: BLE001
            results.append((None, piece))
    return results


# T-SQL `ALTER TABLE t WITH [NO]CHECK ADD CONSTRAINT …` — the enforcement toggle has no PG
# form. Stripped pre-parse (see _transpile_plain) so `WITH CHECK` (which otherwise emits the
# invalid `… WITH CHECK ADD …`) and `WITH NOCHECK` (an opaque Command → unhandled) both become
# a plain, validating `ADD CONSTRAINT …`. The `(?=ADD\b)` lookahead keeps it from touching a
# view's `WITH CHECK OPTION` (there the next token is OPTION, not ADD).
_WITH_CHECK_ADD = _re.compile(r"\bWITH\s+(?:NOCHECK|CHECK)\s+(?=ADD\b)", _re.IGNORECASE)


def _delete_cte_target(stmt: exp.Delete) -> exp.CTE | None:
    """The CTE a `WITH c AS (…) DELETE FROM c …` deletes through, or None for a plain DELETE."""
    target = stmt.this
    with_ = stmt.args.get("with_") or stmt.args.get("with")
    if not isinstance(target, exp.Table) or target.args.get("db") or with_ is None:
        return None
    for cte in with_.expressions:
        if (cte.alias or "").lower() == (target.name or "").lower():
            return cte
    return None


def _rewrite_delete_from_cte(stmt: exp.Delete, cte: exp.CTE) -> exp.Delete | None:
    """T-SQL deletes base-table rows through a single-table CTE (the ROW_NUMBER dedup idiom);
    PostgreSQL cannot DELETE FROM a CTE (issue #3166). Carry each row's `ctid` out of the CTE
    and delete from the base table by it:
        WITH c AS (SELECT ctid AS mj_ctid, … FROM t …) DELETE FROM t WHERE ctid IN (SELECT mj_ctid FROM c WHERE p)
    Returns None for any CTE whose rows do not map one-to-one onto one table (a join, several
    FROM tables, DISTINCT, GROUP BY, a set operation); the caller reports those as a gap."""
    sel = cte.this
    if not isinstance(sel, exp.Select) or sel.args.get("joins") or sel.args.get("distinct") or sel.args.get("group"):
        return None
    from_ = sel.args.get("from_") or sel.args.get("from")
    base = from_.this if from_ is not None else None
    if not isinstance(base, exp.Table) or len(from_.expressions or []) > 0:
        return None
    qualifier = base.alias or None
    sel.select(exp.alias_(exp.column("ctid", table=qualifier), "mj_ctid"), copy=False)
    inner = exp.select("mj_ctid").from_(exp.to_table(cte.alias))
    where = stmt.args.get("where")
    if where is not None:
        inner = inner.where(where.this)
    target = base.copy()
    target.set("alias", None)
    stmt.set("this", target)
    stmt.set("where", exp.Where(this=exp.In(this=exp.column("ctid"), query=exp.Subquery(this=inner))))
    return stmt


_UUID_HEX_REGEX = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"


def _is_uuid_datatype(dt: exp.Expression | None) -> bool:
    return isinstance(dt, exp.DataType) and dt.this == exp.DataType.Type.UUID


def _is_statically_uuid_computed_expr(expr: exp.Expression | None) -> bool:
    """True when `expr` is statically guaranteed to evaluate to NULL or UUID."""
    if expr is None:
        return False
    inner = _unwrap_paren(expr)
    if isinstance(inner, exp.Null):
        return True
    if isinstance(inner, (exp.Cast, exp.TryCast)):
        return _is_uuid_datatype(inner.args.get("to"))
    if isinstance(inner, exp.Convert):
        return _is_uuid_datatype(inner.this)
    if isinstance(inner, exp.Case):
        ifs = inner.args.get("ifs") or []
        if not ifs:
            return False
        if not all(isinstance(i, exp.If) and _is_statically_uuid_computed_expr(i.args.get("true")) for i in ifs):
            return False
        default = inner.args.get("default")
        return default is None or _is_statically_uuid_computed_expr(default)
    if isinstance(inner, exp.Coalesce):
        args = [a for a in [inner.this, *(inner.expressions or [])] if a is not None]
        return bool(args) and all(_is_statically_uuid_computed_expr(a) for a in args)
    if isinstance(inner, exp.Nullif):
        return _is_statically_uuid_computed_expr(inner.this)
    return False


def _is_supported_persisted_uuid_column(cd: exp.ColumnDef, comp: exp.ComputedColumnConstraint) -> bool:
    """True for `col AS (<uuid_expr>) PERSISTED` columns that safely transpile to PG `UUID GENERATED ALWAYS AS (...) STORED`."""
    if not comp.args.get("persisted"):
        return False
    kind = cd.args.get("kind")
    if kind is not None and not _is_uuid_datatype(kind):
        return False
    expr = comp.this
    if not _is_statically_uuid_computed_expr(expr):
        return False
    for node in expr.walk():
        if isinstance(node, exp.TryCast) and not _is_uuid_datatype(node.args.get("to")):
            return False
        if isinstance(node, exp.Convert) and node.args.get("safe") and not _is_uuid_datatype(node.this):
            return False
    return True


def _build_safe_uuid_cast(inner: exp.Expression) -> exp.Case:
    """Pure IMMUTABLE PostgreSQL `TRY_CONVERT(UNIQUEIDENTIFIER, x)` equivalent returning NULL on non-UUID inputs."""
    trimmed_text = exp.func(
        "BTRIM",
        exp.Cast(this=inner.copy(), to=exp.DataType.build("TEXT")),
    )
    return exp.Case(
        ifs=[
            exp.If(
                this=exp.RegexpILike(
                    this=trimmed_text,
                    expression=exp.Literal.string(_UUID_HEX_REGEX),
                ),
                true=exp.Cast(
                    this=trimmed_text.copy(),
                    to=exp.DataType.build("UUID"),
                ),
            )
        ],
        default=exp.Null(),
    )


def _rewrite_try_uuid_in_expr(node: exp.Expression) -> exp.Expression:
    if isinstance(node, exp.TryCast) and _is_uuid_datatype(node.args.get("to")):
        rewritten_arg = node.this.transform(_rewrite_try_uuid_in_expr, copy=False) if node.this is not None else exp.Null()
        return _build_safe_uuid_cast(rewritten_arg)
    if isinstance(node, exp.Convert) and _is_uuid_datatype(node.this):
        expr = node.args.get("expression")
        rewritten_arg = expr.transform(_rewrite_try_uuid_in_expr, copy=False) if expr is not None else exp.Null()
        if node.args.get("safe"):
            return _build_safe_uuid_cast(rewritten_arg)
        return exp.Cast(this=rewritten_arg, to=exp.DataType.build("UUID"))
    return node


def _rewrite_persisted_uuid_computed_columns(stmt: exp.Expression) -> None:
    """Attach explicit `UUID` column type and rewrite `TRY_CONVERT`/`TRY_CAST` to PG-immutable regex guard."""
    if not isinstance(stmt, (exp.Create, exp.Alter)):
        return
    for cd in stmt.find_all(exp.ColumnDef):
        constraints = list(cd.args.get("constraints") or [])
        for c in constraints:
            kind = c.args.get("kind")
            if isinstance(kind, exp.ComputedColumnConstraint) and _is_supported_persisted_uuid_column(cd, kind):
                cd.set("kind", exp.DataType.build("UUID"))
                if kind.this is not None:
                    kind.set("this", kind.this.transform(_rewrite_try_uuid_in_expr, copy=False))
                if kind.args.get("not_null") and not any(
                    isinstance(cc.args.get("kind"), exp.NotNullColumnConstraint) for cc in constraints
                ):
                    constraints.append(exp.ColumnConstraint(kind=exp.NotNullColumnConstraint()))
                    cd.set("constraints", constraints)


def _has_computed_column(stmt: exp.Expression) -> bool:
    """True if `stmt` declares an unsupported computed/generated column (e.g. non-PERSISTED or non-UUID)."""
    for cd in stmt.find_all(exp.ColumnDef):
        for c in cd.args.get("constraints") or []:
            kind = c.args.get("kind")
            if isinstance(kind, exp.ComputedColumnConstraint) and not _is_supported_persisted_uuid_column(cd, kind):
                return True
    return False


# Tables targeted by an unhandled UPDATE earlier in the same migration (#6538 item 2).
# Cleared at the start of every `mj_transpile` call; if a later statement runs
# `ALTER TABLE <same_table> ALTER COLUMN ... SET NOT NULL`, we emit an explicit gap
# rather than letting NOT NULL apply without the backfill that populates the column.
_UNHANDLED_UPDATE_TABLES: set[str] = set()
_RAW_UPDATE_HEAD = _re.compile(
    r"^\s*UPDATE\s+(?P<tgt>" + _TABLE_REF_RE + r")\b",
    _re.IGNORECASE,
)
_RAW_FROM_ALIAS = _re.compile(
    r"\bFROM\s+(?P<tbl>" + _TABLE_REF_RE + r")(?:\s+(?:AS\s+)?(?P<alias>\[[^\]]+\]|\"[^\"]+\"|\w+))?",
    _re.IGNORECASE,
)


def _update_target_table_name(stmt: exp.Update) -> str | None:
    """Resolve the real (lowercased) base table name targeted by an `exp.Update`, resolving
    self-aliased `UPDATE a SET ... FROM Target AS a ...` to `'target'` (#6538 item 2)."""
    tgt = stmt.this
    if not isinstance(tgt, exp.Table) or not tgt.name:
        return None
    tgt_low = tgt.name.lower()
    frm = stmt.args.get(_UPDATE_FROM_KEY)
    if frm is not None and isinstance(frm.this, exp.Table):
        base = frm.this
        if (base.alias or "").lower() == tgt_low and base.name:
            return base.name.lower()
        for j in (base.args.get("joins") or []):
            jt = j.this
            if isinstance(jt, exp.Table) and (jt.alias or "").lower() == tgt_low and jt.name:
                return jt.name.lower()
    for j in (stmt.args.get("joins") or []):
        jt = j.this
        if isinstance(jt, exp.Table) and (jt.alias or "").lower() == tgt_low and jt.name:
            return jt.name.lower()
    return tgt_low


def _extract_raw_update_table(txt: str) -> str | None:
    """Best-effort base table name from raw text of a failed/Command UPDATE statement."""
    cleaned = _strip_leading_sql_comments(txt)
    m = _RAW_UPDATE_HEAD.match(cleaned)
    if not m:
        return None
    tgt_toks = _IDENT_TOKEN.findall(m.group("tgt"))
    tgt_name = (tgt_toks[-1].strip('[]"') if tgt_toks else m.group("tgt").strip('[]"')).lower()
    fm = _RAW_FROM_ALIAS.search(cleaned[m.end():])
    if fm and fm.group("alias"):
        alias = fm.group("alias").strip('[]"').lower()
        if alias == tgt_name:
            from_toks = _IDENT_TOKEN.findall(fm.group("tbl"))
            if from_toks:
                return from_toks[-1].strip('[]"').lower()
    return tgt_name or None


def _record_unhandled_update(stmt: exp.Expression | None, raw: str = "") -> None:
    """Record the target table when an UPDATE statement is routed to unhandled (#6538 item 2)."""
    if isinstance(stmt, exp.Update):
        tname = _update_target_table_name(stmt)
        if tname:
            _UNHANDLED_UPDATE_TABLES.add(tname)
    elif stmt is None or isinstance(stmt, exp.Command):
        tname = _extract_raw_update_table(raw or (stmt.sql(dialect="tsql") if stmt is not None else ""))
        if tname:
            _UNHANDLED_UPDATE_TABLES.add(tname)


def _ast_alter_sets_not_null(stmt: exp.Alter) -> bool:
    """True if an `exp.Alter` statement enforces NOT NULL on a column."""
    for a in (stmt.args.get("actions") or []):
        if isinstance(a, exp.AlterColumn):
            if a.args.get("allow_null") is False:
                return True
            if _re.search(r"\bNOT\s+NULL\b", a.sql(dialect="tsql"), _re.IGNORECASE):
                return True
    return False


def _apply_incremental_ddl_from_text(ddl_src: str) -> None:
    """M18: Apply DDL column-type and column-order deltas from one statement in statement order."""
    if not _INCREMENTAL_SCHEMA_MODE or not ddl_src or not ddl_src.strip():
        return
    inc_orig: list[tuple[str, str, str, str]] = []
    inc_deltas, _ = _collect_schema_column_deltas_with_meta(ddl_src, orig_out=inc_orig)
    if inc_deltas:
        _apply_column_deltas(inc_deltas, _BIT_COLS, _NON_BIT_COLS, _NUMERIC_COLS)
        if _CORE_BIT_COLS:
            # Keep fallback core seeds consistent if an in-file DDL explicitly alters/drops them.
            _discard_core_bit_on_deltas(inc_deltas)
    if inc_orig:
        _apply_table_col_order_deltas(inc_orig, _TABLE_COLS_ORDER)


def _discard_core_bit_on_deltas(deltas: list[tuple[str, str, str, str]]) -> None:
    """Remove affected entries from `_CORE_BIT_COLS` when an in-file DDL drops or retypes them."""
    for op, tname, cname, raw_sname in deltas:
        sname = _canonical_schema(raw_sname)
        if op == "drop_table":
            if sname:
                _CORE_BIT_COLS.difference_update({k for k in _CORE_BIT_COLS if k[0] == sname and k[1] == tname})
            elif not _DEFAULT_SCHEMA or _DEFAULT_SCHEMA == _CORE_SCHEMA:
                _CORE_BIT_COLS.difference_update({k for k in _CORE_BIT_COLS if k[1] == tname})
        elif op in ("drop_col", "numeric", "non_bit", "unknown_col"):
            if sname:
                _CORE_BIT_COLS.discard((sname, tname, cname))
            elif not _DEFAULT_SCHEMA or _DEFAULT_SCHEMA == _CORE_SCHEMA:
                _CORE_BIT_COLS.difference_update({k for k in _CORE_BIT_COLS if k[1] == tname and k[2] == cname})


def _transpile_plain(
    sql: str,
    pretty: bool = False,
    *,
    in_if_exists_guard: bool = False,
    in_do_block: bool = False,
) -> tuple[str, list[dict], list[dict]]:
    """Transpile a chunk of regular SQL via the AST dialect; report unparseable bits.

    Returns (sql, unhandled, dropped). `dropped` records every INTENTIONAL drop (batch-control
    noise, swallowed routine `END`, statement-level RAISERROR, actionless ALTER, …) so that
    accounting reconciles: parsed == emitted + unhandled + dropped (issue #3252 1d). The
    reconciliation is SOFT — a mismatch appends an ACCOUNTING-LEAK gap to `unhandled`, it
    never raises (a raise would crash the transpiler and, via the CLI catch, lose all
    artifacts — the exact RC3 pathology this fix eliminates)."""
    out, unhandled, dropped = [], [], []
    parsed = 0
    protected = _protect_schema_macros(sql)
    # Strip the SQL Server `WITH [NO]CHECK` enforcement toggle before `ADD CONSTRAINT` — it has
    # no PG equivalent and otherwise leaks as invalid `… WITH CHECK ADD …` (see _WITH_CHECK_ADD).
    # ATOM-AWARE: rewrite the toggle ONLY at a real code position. The identical phrase occurring
    # inside a string literal (e.g. a seeded `N'… WITH CHECK ADD …'`) or a comment is data/prose,
    # not the toggle — stripping it there silently corrupts emitted content (issue #3252: never
    # silently alter output). Matches whose head sits in a masked atom are left verbatim.
    _wca_spans = _atom_masked_spans(protected)
    protected = _WITH_CHECK_ADD.sub(
        lambda m: m.group(0) if _pos_in_spans(m.start(), _wca_spans) else "",
        protected,
    )
    # Set after reporting a CREATE PROCEDURE/FUNCTION/TRIGGER: the routine's closing
    # `END` often parses as its own dangling statement — it belongs to the routine we
    # just reported, not to a new gap.
    swallow_routine_end = False
    for stmt, raw in _parse_resilient(protected):
        parsed += 1
        if swallow_routine_end:
            swallow_routine_end = False
            tail = (raw or (stmt.sql(dialect="tsql") if stmt is not None else "")).strip().rstrip(";").strip()
            if tail.upper() == "END":
                dropped.append({"kind": "ROUTINE-END", "snippet": _gap_snippet(tail)})
                continue
        if stmt is None:
            di = _transpile_drop_index(raw)
            if di is not None:
                out.append(di)
                continue
            _record_unhandled_update(None, raw)
            _apply_incremental_ddl_from_text(raw)
            cleaned_raw = _strip_leading_sql_comments(raw)
            if _re.match(r"^DECLARE\b", cleaned_raw, _re.IGNORECASE):
                unhandled.append({"kind": "DECLARE", "snippet": _gap_snippet(cleaned_raw)})
                continue
            if _re.match(r"^THROW\b", cleaned_raw, _re.IGNORECASE) or (
                _re.match(r"^IF\b", cleaned_raw, _re.IGNORECASE) and _has_code_word(cleaned_raw, "THROW")
            ):
                unhandled.append({"kind": "THROW", "snippet": _gap_snippet(cleaned_raw)})
                continue
            unhandled.append({"kind": "parse-error", "snippet": _gap_snippet(raw.strip())})
            continue
        # A T-SQL `IF …` statement that the IF-EXISTS envelope did NOT capture (e.g. a
        # block-less IF/ELSE — issue #3252 RC1) reaches here as exp.If/exp.IfBlock. sqlglot's
        # PG generator emits an EMPTY string for these, which is a SILENT DROP (the six bare
        # `;` of the original bug). Report it as a gap; never let it emit nothing.
        if isinstance(stmt, _IF_NODE_TYPES):
            txt = _strip_leading_sql_comments(raw or stmt.sql(dialect="tsql"))
            _apply_incremental_ddl_from_text(txt)
            kind = "THROW" if _has_code_word(txt, "THROW") else "IF-BLOCK"
            unhandled.append({"kind": kind, "snippet": _gap_snippet(txt)})
            continue
        # Bare T-SQL `THROW;` (rethrow) parses as a lone Column/Identifier `"THROW"` and would
        # emit invalid `"THROW";` with zero gaps (#5567). Report it as an unhandled THROW gap.
        if (
            (isinstance(stmt, exp.Column) and not stmt.table and (stmt.name or "").upper() == "THROW")
            or (isinstance(stmt, exp.Identifier) and (stmt.name or "").upper() == "THROW")
        ):
            txt = _strip_leading_sql_comments(raw or stmt.sql(dialect="tsql"))
            unhandled.append({"kind": "THROW", "snippet": _gap_snippet(txt)})
            continue
        # Standalone seed of schema-derived metadata → drop; CodeGen regenerates it.
        # (The _METADATA_TABLES matcher is intentionally disabled today; instrumented for
        # accounting completeness should it ever be re-enabled.)
        if isinstance(stmt, exp.Insert) and _METADATA_TABLES.search(stmt.sql(dialect="tsql")):
            dropped.append({"kind": "METADATA-INSERT", "snippet": _gap_snippet(stmt.sql(dialect="tsql"))})
            continue
        # Hand-written routines MUST be detected BEFORE the Declare/Parameter branch below:
        # a routine body is full of `@params`, and version-dependently the whole routine can
        # carry exp.Parameter nodes (the pinned 27.x models proc params that way; 30.x does
        # not). If the Parameter branch caught it first, the routine would be reported WITHOUT
        # `swallow_routine_end`, leaving the resilient split's dangling `END` as a spurious
        # second gap (27.x) or a bogus emitted `END;` (30.x). Two forms:
        #  (a) well-parsed exp.Create PROCEDURE/FUNCTION/TRIGGER — the dedicated branch just
        #      below (hoisted above the Parameter branch for exactly this reason);
        #  (b) a routine header sqlglot mis-parsed as an opaque Command (e.g. some
        #      `CREATE TRIGGER … ON …` forms) — the text-based fallback here.
        if not isinstance(stmt, exp.Create):
            head_txt = _strip_leading_sql_comments(stmt.sql(dialect="tsql"))
            if _re.match(r"^\s*CREATE\s+(?:OR\s+ALTER\s+)?(?:PROC(?:EDURE)?|FUNCTION|TRIGGER)\b", head_txt, _re.IGNORECASE):
                unhandled.append({"kind": _first_keyword(head_txt), "snippet": _gap_snippet(head_txt)})
                swallow_routine_end = True
                continue
        # Hand-written routines: a T-SQL PROCEDURE/FUNCTION/TRIGGER body cannot be
        # transpiled mechanically (parameter syntax, control flow, and the body itself
        # are all T-SQL) — naive emission produces invalid PG like `$x INT AS BEGIN …`.
        # The classifier flags these files needs-hand-authoring; here we report the
        # routine so it lands in the gap comments instead of half-translated output.
        if isinstance(stmt, exp.Create) and (stmt.args.get("kind") or "").upper() in (
            "PROCEDURE",
            "FUNCTION",
            "TRIGGER",
        ):
            txt = stmt.sql(dialect="tsql")
            name = stmt.find(exp.Table)
            prefix = (_restore_schema_macros(name.sql(dialect="tsql")) + " — ") if name else ""
            unhandled.append({
                "kind": f"CREATE-{(stmt.args.get('kind') or '').upper()}",
                "snippet": prefix + _gap_snippet(txt),
            })
            swallow_routine_end = True
            continue
        # sqlglot 30.x parses `EXEC proc @arg=...` as `exp.Execute` (with `exp.Parameter` args)
        # instead of `exp.Command`. Handle core refresh EXECs and sp_refreshview BEFORE the
        # Parameter guard below so 27.x and 30.x behave identically.
        if _EXECUTE_NODE_TYPES and isinstance(stmt, _EXECUTE_NODE_TYPES):
            txt = _strip_leading_sql_comments(raw or stmt.sql(dialect="tsql"))
            cr = _transpile_core_refresh_exec(txt)
            if cr is not None:
                out.append(cr)
                continue
            rv = _refreshview_target(txt)
            if rv is not None:
                dropped.append({"kind": "SP-REFRESHVIEW", "snippet": rv})
                continue
            unhandled.append({"kind": _first_keyword(txt), "snippet": _gap_snippet(txt)})
            continue
        # Dynamic/non-literal SWITCHOFFSET(x, col/@tz) has no safe mechanical PG rewrite;
        # check BEFORE the Parameter guard so `SWITCHOFFSET(x, @tz)` emits the named gap (#7675).
        if _has_dynamic_switchoffset(stmt):
            txt = stmt.sql(dialect="tsql")
            _record_unhandled_update(stmt, txt)
            unhandled.append({"kind": "SWITCHOFFSET-DYNAMIC", "snippet": _gap_snippet(txt)})
            continue
        # Literal-offset SWITCHOFFSET outside a wall-clock cast/truncation context (CAST/CONVERT
        # to DATETIME2/DATETIME/DATE/TIMESTAMP, DATEADD, DATEDIFF) would silently return naive PG
        # TIMESTAMP where SQL Server returns offset-preserving DATETIMEOFFSET (#7675).
        if _has_switchoffset_outside_cast(stmt):
            txt = stmt.sql(dialect="tsql")
            _record_unhandled_update(stmt, txt)
            unhandled.append({"kind": "SWITCHOFFSET-OUTSIDE-CAST", "snippet": _gap_snippet(txt)})
            continue
        # T-SQL procedural glue with no standalone PG equivalent — DECLARE @v / SET @v /
        # SELECT @v = ... / IF @v ... EXEC('...'). In Category-B (regular DDL/DML) these
        # only appear as leaked imperative logic (e.g. dynamic auto-named-constraint
        # drops); real proc/function bodies are classified hand-procedural upstream and
        # never reach here. Emitting them produces invalid `$v` SQL — report, don't emit.
        # Detect by the presence of a T-SQL `@v` (which parses to exp.Parameter) rather than
        # by statement type: sqlglot's node type for these varies across versions (e.g. `IF …`
        # is exp.If in some, exp.IfBlock in others), and an enumerated list silently leaks the
        # ones it misses. The protected Flyway macro is an Identifier, not a Parameter, so this
        # never false-positives on `${flyway:defaultSchema}`.
        # An expression COLLATE (`c COLLATE Latin1_General_BIN2 <> 'y'`) encodes case-sensitivity
        # that PG can't express by mechanically dropping the qualifier without changing semantics
        # (see `_strip_collate`); report so the migration falls back to a hand-authored PG form.
        if isinstance(stmt, exp.Declare) or stmt.find(exp.Parameter) is not None or stmt.find(exp.Collate) is not None:
            txt = stmt.sql(dialect="tsql")
            _record_unhandled_update(stmt, txt)
            unhandled.append({"kind": _first_keyword(txt), "snippet": _gap_snippet(txt)})
            continue
        # Self-aliased / joined UPDATE…FROM shapes with no semantics-preserving PG
        # rewrite (outer join on joined target, RIGHT/FULL outer join, ambiguous target,
        # or unresolvable unqualified column on LEFT JOIN self-join) — report, don't emit.
        if isinstance(stmt, exp.Update):
            upd_gap = _update_from_gap_kind(stmt)
            if upd_gap is not None:
                txt = stmt.sql(dialect="tsql")
                _record_unhandled_update(stmt, txt)
                unhandled.append({"kind": upd_gap, "snippet": _gap_snippet(txt)})
                continue
        # CONVERT of a binary value (HASHBYTES, a VARBINARY cast) with a style other than 1/2:
        # no mechanical PG form, and the stock output reads the style as a date format.
        if _unsupported_binary_convert(stmt):
            txt = stmt.sql(dialect="tsql")
            _record_unhandled_update(stmt, txt)
            unhandled.append({"kind": "CONVERT-BINARY-STYLE", "snippet": _gap_snippet(txt)})
            continue
        # T-SQL `DELETE TOP (n) FROM t` misparses on BOTH versions into a spurious multi-table
        # DELETE (`DELETE "TOP" AS _t0(n) FROM t`) — invalid PG with no mechanical rewrite (PG
        # would need a ctid/CTE form). The signature is a DELETE carrying a `tables` list (PG puts
        # the target in `this`, not `tables`) whose entry is the swallowed `TOP` keyword.
        if isinstance(stmt, exp.Delete) and any(
                isinstance(t, exp.Table) and (t.name or "").upper() == "TOP"
                for t in (stmt.args.get("tables") or [])):
            unhandled.append({"kind": "DELETE-TOP", "snippet": _gap_snippet(stmt.sql(dialect="tsql"))})
            continue
        # T-SQL `DELETE alias FROM T alias LEFT/RIGHT/FULL JOIN ...` or multi-table DELETE:
        # inner-join DELETE is rewritten to `DELETE FROM ... USING ... WHERE ...` below; outer-join
        # and unrecognized multi-table DELETE shapes are reported rather than emitted as invalid PG.
        if isinstance(stmt, exp.Delete):
            del_gap = _delete_join_gap_kind(stmt)
            if del_gap is not None:
                unhandled.append({"kind": del_gap, "snippet": _gap_snippet(stmt.sql(dialect="tsql"))})
                continue
        # `WITH c AS (…) DELETE FROM c` — PG cannot delete through a CTE. Rewrite the single-table
        # form to a ctid delete on the base table; report any other shape (issue #3166).
        if isinstance(stmt, exp.Delete):
            cte = _delete_cte_target(stmt)
            if cte is not None:
                txt = stmt.sql(dialect="tsql")
                if _rewrite_delete_from_cte(stmt, cte) is None:
                    unhandled.append({"kind": "DELETE-FROM-CTE", "snippet": _gap_snippet(txt)})
                    continue
        # Computed/generated columns (`col AS (expr) [PERSISTED]`) can't be transpiled — report
        # (would emit a type-less `GENERATED ALWAYS AS (...) STORED`; see _has_computed_column).
        # Only CREATE/ALTER declare columns — gate on type so the subtree walk skips the huge
        # metadata INSERTs in baseline dumps (thousands of VALUES rows) it could never match.
        if isinstance(stmt, (exp.Create, exp.Alter)) and _has_computed_column(stmt):
            _apply_incremental_ddl_from_text(raw or stmt.sql(dialect="tsql"))
            unhandled.append({"kind": "COMPUTED-COLUMN", "snippet": _gap_snippet(stmt.sql(dialect="tsql"))})
            continue
        if isinstance(stmt, exp.Command):
            # sqlglot may glom a preceding comment onto the Command (`/* note */ ALTER …`),
            # which defeats the `^ALTER` anchors below; match against the bare statement.
            txt = _strip_leading_sql_comments(stmt.sql(dialect="tsql"))
            # T-SQL standalone column-default constraint — sqlglot can't parse it, so it
            # lands here as a Command. Emit the PG `ALTER COLUMN … SET DEFAULT` form.
            dc = _transpile_default_constraint(txt)
            if dc is not None:
                out.append(dc)
                continue
            # T-SQL `ALTER TABLE … ALTER COLUMN c <type> [NOT] NULL` — also a Command.
            # If an earlier UPDATE targeting the same table was unhandled, setting NOT NULL
            # would fail against unbackfilled NULLs — surface an explicit gap (#6538 item 2).
            ac_nn_tbl = _alter_column_not_null_table(txt)
            if ac_nn_tbl is not None and ac_nn_tbl in _UNHANDLED_UPDATE_TABLES:
                unhandled.append({"kind": "DEPENDENT-NOT-NULL-AFTER-UNHANDLED-UPDATE", "snippet": _gap_snippet(txt)})
                continue
            ac = _transpile_alter_column(txt)
            if ac is not None:
                out.append(ac)
                _apply_incremental_ddl_from_text(txt)
                continue
            di = _transpile_drop_index(txt)
            if di is not None:
                out.append(di)
                continue
            cr = _transpile_core_refresh_exec(txt)
            if cr is not None:
                out.append(cr)
                continue
            rv = _refreshview_target(txt)
            if rv is not None:
                dropped.append({"kind": "SP-REFRESHVIEW", "snippet": rv})
                continue
            # SQL Server batch-control noise — not needed on PG, drop silently (only standalone
            # batch-control directives; never swallow a Command carrying a glued THROW/DML body).
            if _re.match(
                r"^\s*(?:BEGIN\s+TRY|END\s+TRY|BEGIN\s+CATCH|END\s+CATCH|SET\s+NOEXEC(?:\s+(?:ON|OFF))?|GO)\s*(?:;\s*)?$",
                txt,
                _re.IGNORECASE,
            ):
                dropped.append({"kind": "BATCH-CONTROL", "snippet": _gap_snippet(txt)})
                continue
            _record_unhandled_update(stmt, txt)
            _apply_incremental_ddl_from_text(txt)
            cmd_kind = "THROW" if _has_code_word(txt, "THROW") else _first_keyword(txt)
            unhandled.append({"kind": cmd_kind, "snippet": _gap_snippet(txt)})
            continue
        # T-SQL `SET IDENTITY_INSERT t ON/OFF` — no PG equivalent (PG uses OVERRIDING SYSTEM
        # VALUE per-INSERT). `…ON` lands as an unhandled Command; `…OFF` parses to exp.Set and
        # would emit invalid `SET "IDENTITY_INSERT" = t AS "OFF"`. Report (must precede the
        # SET-NOISE drop below so it lands as a gap, not a silent drop).
        if isinstance(stmt, exp.Set) and _re.search(
                r"\bIDENTITY_INSERT\b", stmt.sql(dialect="tsql"), _re.IGNORECASE):
            unhandled.append({"kind": "SET-IDENTITY-INSERT", "snippet": _gap_snippet(stmt.sql(dialect="tsql"))})
            continue
        # SS session/batch-control SETs have no PG equivalent and error as unrecognized
        # config params — drop them (NOEXEC, NOCOUNT, XACT_ABORT, QUOTED_IDENTIFIER, ANSI_*).
        if isinstance(stmt, exp.Set) and _re.search(
            r"\b(NOEXEC|NOCOUNT|XACT_ABORT|QUOTED_IDENTIFIER|ANSI_NULLS|ANSI_PADDING|ANSI_WARNINGS|"
            r"ARITHABORT|CONCAT_NULL_YIELDS_NULL|NUMERIC_ROUNDABORT)\b",
            stmt.sql(dialect="tsql"), _re.IGNORECASE):
            dropped.append({"kind": "SET-NOISE", "snippet": _gap_snippet(stmt.sql(dialect="tsql"))})
            continue
        # RAISERROR(...) at statement level is invalid PG outside a function — drop it
        # (inside an IF…BEGIN guard it is handled as RAISE EXCEPTION by the DO-block path).
        if isinstance(stmt, exp.Anonymous) and (stmt.name or "").upper() == "RAISERROR":
            dropped.append({"kind": "RAISERROR", "snippet": _gap_snippet(stmt.sql(dialect="tsql"))})
            continue
        # `ALTER TABLE t ALTER COLUMN c <type>` with NO nullability spec parses cleanly
        # (unlike the `… NULL`/`… NOT NULL` forms, which land as opaque Commands). Route
        # it through the same structured emission as those, so it gets the dependent-view
        # drop and T-SQL's implied nullability reset (omitting the spec → NULLable).
        if isinstance(stmt, exp.Alter):
            alter_tbl = _table_name_of(stmt)
            if alter_tbl and alter_tbl in _UNHANDLED_UPDATE_TABLES and _ast_alter_sets_not_null(stmt):
                unhandled.append({
                    "kind": "DEPENDENT-NOT-NULL-AFTER-UNHANDLED-UPDATE",
                    "snippet": _gap_snippet(stmt.sql(dialect="tsql")),
                })
                continue
            acts = stmt.args.get("actions") or []
            if len(acts) == 1 and isinstance(acts[0], exp.AlterColumn) and acts[0].args.get("dtype"):
                alter_raw = stmt.sql(dialect="tsql")
                ac = _transpile_alter_column(alter_raw)
                if ac is not None:
                    out.append(ac)
                    _apply_incremental_ddl_from_text(alter_raw)
                    continue
        # DROP kind normalization / gating (issue #3252 heavy smoke):
        #  • `DROP PROC` — sqlglot keeps the T-SQL abbreviation, which is invalid PG. Spell it
        #    out to PROCEDURE. (The ONE real invalid-PG emission in the v5 ledger — V202605091143.)
        #  • `DROP TRIGGER` — PG requires an `ON <table>` clause; sqlglot (30.x) emits it WITHOUT
        #    one (invalid). 27.x parses it as an opaque Command (already unhandled). Report so
        #    both versions converge on a gap rather than emit the ON-less form.
        if isinstance(stmt, exp.Drop):
            dk = (stmt.args.get("kind") or "").upper()
            if dk == "PROC":
                stmt.set("kind", "PROCEDURE")
            elif dk == "TRIGGER":
                unhandled.append({"kind": "DROP-TRIGGER", "snippet": _gap_snippet(stmt.sql(dialect="tsql"))})
                continue
            elif dk == "INDEX":
                # 30.x parses the T-SQL `DROP INDEX ix ON t` and would emit it unchanged.
                di = _transpile_drop_index(raw or stmt.sql(dialect="tsql"))
                if di is not None:
                    out.append(di)
                    continue
        if isinstance(stmt, exp.Create) and (stmt.args.get("kind") or "").upper() in (
                "NONCLUSTERED INDEX", "CLUSTERED INDEX"):
            stmt.set("kind", "INDEX")  # PG has no CLUSTERED/NONCLUSTERED qualifier
        stmt = _normalize_setop_branch_types(stmt)
        stmt = _rewrite_boolean_int_comparisons(stmt)
        # copy=False mutates the parsed tree IN PLACE across all passes. Each pass otherwise
        # deep-copies the whole statement AST (sqlglot's transform default), so a 15-pass chain
        # was 15 full tree deep-copies per statement — the dominant cost on 50 MB baselines
        # (deepcopy alone was ~40% of total runtime; see the perf note in _next_match). The
        # parsed `stmt` is used once here and discarded, so in-place mutation is safe, and the
        # pass ordering is unchanged: each pass still sees the prior pass's edits.
        stmt = (
            stmt.transform(_rewrite_update_outer_join, copy=False)  # LEFT-join self-aliased UPDATE → ctid self-join
            .transform(_rewrite_update_from_alias, copy=False)  # restructures UPDATE before other rewrites
            .transform(_rewrite_delete_from_join, copy=False)  # T-SQL joined DELETE → PG DELETE ... USING ...
            .transform(_rewrite_dateadd_datediff_trunc, copy=False)  # DATEADD/DATEDIFF truncation → DATE_TRUNC (#7675)
            .transform(_rewrite_switchoffset, copy=False)  # SWITCHOFFSET → AT TIME ZONE 'UTC' [± INTERVAL] (#7675)
            .transform(_simplify_utc_datetime2_to_date, copy=False)  # CAST(CAST(UTC AS DATETIME2) AS DATE) → CAST(UTC AS DATE)
            .transform(_rewrite_binary_convert, copy=False)  # CONVERT(VARCHAR, <binary>, 1|2) → hex text
            .transform(_unique_constraints_nulls_not_distinct, copy=False)  # SS NULL semantics on UNIQUE
            .transform(_rewrite_insert_booleans, copy=False)  # seed-INSERT 1/0 → TRUE/FALSE for bit cols
            .transform(_fix_misparsed_table_constraint, copy=False)
            .transform(_rewrite_functions, copy=False)
            .transform(_rewrite_boolean_defaults, copy=False)
            .transform(_strip_default_constraint_names, copy=False)  # PG has no named column defaults
            .transform(_rewrite_string_concat, copy=False)
            .transform(_strip_national, copy=False)
            .transform(_strip_collate, copy=False)
            .transform(_drop_isjson_checks, copy=False)  # drop ISJSON CHECK constraints BEFORE…
            .transform(_rewrite_isjson_eq, copy=False)   # …rewriting surviving ISJSON predicates (WHERE)
            .transform(_rewrite_isjson_bare, copy=False)
            .transform(_fold_clustered_constraints, copy=False)
            .transform(_strip_nulls_ordering, copy=False)
            .transform(_column_fk_to_reference, copy=False)
            .transform(
                lambda n: _rewrite_dual_case_drop_constraint(n, in_if_exists_guard=in_if_exists_guard),
                copy=False,
            )  # dual-case DROP CONSTRAINT for guarded drops (#6252)
            .transform(_split_multi_add_constraint, copy=False)  # PG needs ADD per constraint; run last
            .transform(_sanitize_nested_comments, copy=False)  # break /* */ in comments (pin version-skew)
        )
        _rewrite_persisted_uuid_computed_columns(stmt)
        # An ALTER TABLE whose only action was dropped (e.g. an ISJSON ADD CONSTRAINT)
        # is left actionless — emitting bare `ALTER TABLE x` is a PG syntax error. Skip.
        # NOTE: do NOT render the actionless ALTER to T-SQL for the snippet — sqlglot's
        # tsql alter_sql does actions[0] and raises IndexError on an empty action list.
        # Use the (safe) table name instead.
        if isinstance(stmt, exp.Alter) and not stmt.args.get("actions"):
            tbl = stmt.find(exp.Table)
            dropped.append({
                "kind": "ALTER-ACTIONLESS",
                "snippet": _gap_snippet(tbl.sql(dialect="tsql") if tbl is not None else "ALTER TABLE"),
            })
            continue
        # Behavioral self-check: any `boolean = integer` comparison the coercion pass didn't
        # eliminate would abort on PG. Surface it as a gap (not silent output) so the gap
        # count reflects type-correctness, not just parseability.
        residual = _residual_boolean_int(stmt)
        if residual:
            _record_unhandled_update(stmt)
            unhandled.append({"kind": "BOOL-INT-RESIDUAL", "snippet": _gap_snippet("; ".join(residual), limit=120)})
            continue
        # Unguarded mixed-case `ALTER TABLE tbl DROP CONSTRAINT [CK_Mixed_Case]`: emit strict
        # `DO $$` lookup+drop block(s) that raise if neither spelling exists (#6252).
        if isinstance(stmt, exp.Alter):
            strict_drop = _emit_alter_with_unguarded_mixed_case_drops(
                stmt,
                pretty=pretty,
                in_if_exists_guard=in_if_exists_guard,
                in_do_block=in_do_block,
            )
            if strict_drop is not None:
                out.append(strict_drop)
                _apply_incremental_ddl_from_text(raw or stmt.sql(dialect="tsql"))
                continue
        # EMPTY-EMISSION postcondition (issue #3252 1b): sqlglot's generator treats an
        # unsupported node as a WARNING and returns "" — which would append a bare `;` and
        # vanish the source statement silently. Any non-empty source statement that renders
        # to empty/whitespace is REPORTED as a gap, never emitted. This closes the whole
        # class of "generator warned and returned nothing", not just the IfBlock instance.
        rendered = stmt.sql(dialect=MJPostgres, pretty=pretty, identify=True)
        if not rendered.strip().strip(";").strip():
            txt = stmt.sql(dialect="tsql")
            _record_unhandled_update(stmt, txt)
            unhandled.append({"kind": "EMPTY-EMISSION", "snippet": _gap_snippet(txt)})
            continue
        prelude = _drop_column_prelude(stmt)
        out.append(f"{prelude}\n{rendered}" if prelude else rendered)
        if isinstance(stmt, (exp.Create, exp.Alter, exp.Drop)):
            _apply_incremental_ddl_from_text(raw or stmt.sql(dialect="tsql"))
    # SOFT reconciliation (issue #3252 1d): every parsed statement must land in exactly one
    # bucket. A mismatch means a drop site was missed — surface it as a gap so it is loud and
    # gets artifacts, but NEVER raise (a raise would abort the whole conversion run with zero
    # artifacts). `emitted` is counted at source-statement granularity (len(out)), NOT by
    # re-splitting the emitted body — a single statement can expand to a multi-`;` DO block.
    accounted = len(out) + len(unhandled) + len(dropped)
    if parsed != accounted:
        unhandled.append({
            "kind": "ACCOUNTING-LEAK",
            "snippet": f"parsed={parsed} but emitted={len(out)}+unhandled={len(unhandled)}+dropped={len(dropped)}={accounted}",
        })
    return (";\n".join(out) + (";" if out else "")), unhandled, dropped


_RAISERROR = _re.compile(r"RAISERROR\s*\(\s*(N?'(?:[^']|'')*'|@?\w+)", _re.IGNORECASE)

# Statement-starter keywords that begin a NEW T-SQL statement. PRINT and RETURN are EXCLUDED:
# after a RAISERROR aborts (→ RAISE EXCEPTION) they are moot, so the guard fast path treats a
# trailing PRINT/RETURN as benign. Any OTHER starter glued on with no `;` (T-SQL makes the
# terminator optional) is a REAL statement the fast path must NOT swallow (issue #3252 code review:
# `RAISERROR(...) PRINT 'x' UPDATE …` — the UPDATE rode in behind the PRINT and vanished silently).
_REAL_STMT_STARTERS = frozenset({
    "UPDATE", "INSERT", "DELETE", "MERGE", "SELECT", "EXEC", "EXECUTE", "CREATE",
    "ALTER", "DROP", "TRUNCATE", "DECLARE", "SET", "WHILE", "RAISERROR", "THROW",
    "GRANT", "REVOKE", "DENY", "BEGIN", "COMMIT", "ROLLBACK", "SAVE", "WAITFOR",
    "GOTO", "USE", "BREAK", "CONTINUE", "IF",
})


def _has_real_stmt_starter(s: str) -> bool:
    """True if `s` has a real statement-starter (see _REAL_STMT_STARTERS) at paren depth 0,
    atom-aware. A scalar PRINT/RETURN argument never places one at depth 0 — a subquery's SELECT
    lives inside parens (depth > 0) — so a depth-0 hit means a real statement is glued on with no
    semicolon and must NOT be swallowed by the PRINT/RETURN exemption (issue #3252 code review)."""
    i, n, depth = 0, len(s), 0
    while i < n:
        j = _scan_atom(s, i)
        if j != i:  # string / comment / [bracketed] / "quoted" — a keyword inside is data, not code
            i = j
            continue
        c = s[i]
        if c == "(":
            depth += 1
            i += 1
            continue
        if c == ")":
            depth = max(0, depth - 1)
            i += 1
            continue
        m = _WORD.match(s, i)
        if m:
            if depth == 0 and m.group(0).upper() in _REAL_STMT_STARTERS:
                return True
            i = m.end()
            continue
        i += 1
    return False


def _is_raiserror_only(stmt: str) -> bool:
    """True if `stmt` is a lone RAISERROR(...) call with no REAL statement glued after it. T-SQL
    makes the terminating `;` optional, so a sibling routinely follows with no separator
    (`RAISERROR(...) \n UPDATE ...`); _split_top_level_statements breaks on `;` only, so it hands
    that whole run in as ONE piece. Scan past the RAISERROR call's matched `)` (atom-aware, so a
    `(` inside the message string doesn't fool it): a trailing RETURN / PRINT / comment / blank is
    NOT a sibling (a RETURN is moot after the RAISE aborts), but a REAL statement riding after them
    — even glued behind a semicolon-less PRINT (`… PRINT 'x' UPDATE …`) — makes this NOT
    raiserror-only (#3252 code review). The PRINT/RETURN exemption is narrow, not a blanket skip."""
    if not _RAISERROR.match(stmt):
        return False
    open_paren = stmt.find("(")
    if open_paren < 0:
        return False
    close = _match_paren(stmt, open_paren)
    if close < 0:
        return False
    return not _has_real_stmt_starter(stmt[close:])


def _raiserror_has_siblings(body: str) -> bool:
    """True if `body` contains a meaningful statement OTHER than a single RAISERROR (a benign
    trailing PRINT / RETURN / comment / blank doesn't count). The RAISERROR→RAISE-EXCEPTION guard
    fast path collapses the guard to ONE `RAISE EXCEPTION`, so it is only safe when exactly ONE
    RAISERROR stands alone; a paired real statement — OR a SECOND RAISERROR — would be silently
    dropped (issue #3252). Because T-SQL's `;` is optional, a real statement can ride glued after a
    PRINT with no separator, so a piece that merely STARTS with PRINT is NOT automatically benign:
    consume the PRINT/RETURN and check the remainder for a real starter. _is_raiserror_only handles
    the semicolon-less RAISERROR shape a bare `;`-split misses; the count guards the semicolon-
    SEPARATED double-RAISERROR (`RAISERROR('a'); RAISERROR('b')`), whose second call splits into its
    own lone-raiserror piece and must not fold away unaccounted (issue #3252 code review 2)."""
    raiserrors = 0
    for s in _split_top_level_statements(body):
        stmt = _strip_leading_sql_comments(s).strip(" \t\r\n;")
        if not stmt:
            continue
        if _is_raiserror_only(stmt):
            raiserrors += 1
            if raiserrors > 1:
                return True  # a 2nd RAISERROR can't fold into the single RAISE EXCEPTION — a sibling
            continue
        head = _re.match(r"(?:PRINT|RETURN)\b", stmt, _re.IGNORECASE)
        if head and not _has_real_stmt_starter(stmt[head.end():]):
            continue  # a lone benign PRINT/RETURN — nothing real glued after it
        return True
    return False

# Inline entity-metadata INSERTs (Entity / EntityField / ApplicationEntity / …) in a
# FEATURE migration are KEPT and transpiled — NOT dropped. Empirically, `mj codegen` on
# PostgreSQL regenerates SQL *objects* (views, CRUD functions, triggers — already dropped
# by the splitter's CodeGen-block extraction) but does NOT introspect the schema to (re)create
# Entity/EntityField *metadata rows* the way SQL-Server CodeGen does (the schema-management
# sprocs that drive that — spUpdateExistingEntitiesFromSchema, … — are SQL-Server-only).
# So a new entity's registration rows have NO other source: dropping them leaves the entity
# absent from metadata, and CodeGen then generates no view/sproc for it (a parity gap of
# exactly the new-entity views/sprocs). Pure-metadata `*_Metadata_Sync` migrations are still
# fully re-seeded via `mj sync push` — the SPLITTER routes those to reseed (empty kept-TSQL),
# so they never reach here. This matcher is therefore intentionally disabled (matches nothing).
_METADATA_TABLES = _re.compile(r"(?!x)x")


def _transpile_extprop_segment(
    text: str,
    pretty: bool = False,
    *,
    in_if_exists_guard: bool = False,
    in_do_block: bool = False,
) -> tuple[str, list[dict], list[dict]]:
    """Transpile a text segment that may interleave sp_add/dropextendedproperty envelopes
    with plain SQL — used for IF…BEGIN bodies, where a guarded INSERT can sit next to an
    extprop EXEC (the top-level batch walker handles the same mix outside blocks).
    Returns (sql, unhandled, dropped) — `dropped` accumulated from the plain-SQL gaps."""
    out: list[str] = []
    unhandled: list[dict] = []
    dropped: list[dict] = []
    pos = 0
    while pos < len(text):
        ext = _SP_EXTPROP.search(text, pos)
        dxp = _SP_DROPEXTPROP.search(text, pos)
        nxt = min([x for x in (ext, dxp) if x], key=lambda x: x.start(), default=None)
        gap = text[pos:] if nxt is None else text[pos:nxt.start()]
        if gap.strip():
            s, u, d = _transpile_plain(
                gap,
                pretty,
                in_if_exists_guard=in_if_exists_guard,
                in_do_block=in_do_block,
            )
            if s.strip():
                out.append(s)
            unhandled.extend(u)
            dropped.extend(d)
        if nxt is None:
            break
        if nxt is ext:
            comment = _transpile_sp_addextendedproperty(nxt.group("args"))
            if comment:
                out.append(comment)
            elif comment is None:
                unhandled.append({"kind": "sp_addextendedproperty", "snippet": _gap_snippet(nxt.group(0))})
        else:
            comment = _transpile_sp_dropextendedproperty(nxt.group("args"))
            if comment:
                out.append(comment)
            elif comment is None:
                unhandled.append({"kind": "sp_dropextendedproperty", "snippet": _gap_snippet(nxt.group(0))})
        pos = nxt.end()
    return "\n".join(out), unhandled, dropped


# SS catalog references in a guard condition (sys.* views / OBJECT_ID()) — meaningless
# on PG; the common shapes are translated to PG catalog equivalents, the rest reported.
_SYS_CATALOG_REF = _re.compile(r"\bsys\s*\.\s*\w+|\bOBJECT_ID\s*\(", _re.IGNORECASE)
_SYS_TABLE = _re.compile(r"\bsys\s*\.\s*(\w+)", _re.IGNORECASE)
_OBJECT_ID_PRED = _re.compile(
    r"\b(?P<col>(?:\w+\s*\.\s*)?(?:parent_object_id|object_id))\s*=\s*"
    r"OBJECT_ID\s*\(\s*N?'(?P<obj>[^']+)'\s*(?:,\s*N?'(?P<type>[^']*)'\s*)?\)",
    _re.IGNORECASE,
)
_OBJECT_ID_ARG = _re.compile(
    r"\bOBJECT_ID\s*\(\s*N?'(?P<obj>[^']+)'\s*(?:,\s*N?'(?P<type>[^']*)'\s*)?\)", _re.IGNORECASE
)
_NAME_EQ = _re.compile(r"(?:\bname|\[name\])\s*=\s*N?'(?P<name>[^']+)'", _re.IGNORECASE)
_SYS_TYPE_PRED = _re.compile(
    r"\b(?:\w+\s*\.\s*)?type\s*(?:=\s*N?'(?P<single>[A-Za-z]+)'|IN\s*\(\s*(?P<list>N?'[A-Za-z]+'(?:\s*,\s*N?'[A-Za-z]+')*)\s*\))",
    _re.IGNORECASE,
)
_SYS_CONSTRAINT_VIEWS: dict[str, str] = {
    "check_constraints": " AND con.contype = 'c'",
    "foreign_keys": " AND con.contype = 'f'",
    "key_constraints": " AND con.contype IN ('p', 'u')",
    "default_constraints": "",
}
_SYS_OBJECT_CONSTRAINT_CONTYPES: dict[str, str | None] = {
    "C": "c",
    "F": "f",
    "UQ": "u",
    "PK": "p",
    "D": None,
}
# Predicate shapes the translator understands; anything left over in the WHERE clause
# beyond these (plus AND/whitespace/parens) makes the guard untranslatable.
_KNOWN_SYS_PREDS = (
    _re.compile(r"\b\w+(?:\s*\.\s*\w+)?\s*=\s*OBJECT_ID\s*\([^)]*\)", _re.IGNORECASE),
    _re.compile(r"(?:\b(?:\w+\s*\.\s*)?name|(?:\w+\s*\.\s*)?\[name\])\s*=\s*N?'[^']*'", _re.IGNORECASE),
    _re.compile(
        r"\b(?:\w+\s*\.\s*)?type\s*(?:=\s*N?'(?:U|C|F|UQ|PK|D)'|IN\s*\(\s*N?'(?:U|C|F|UQ|PK|D)'(?:\s*,\s*N?'(?:U|C|F|UQ|PK|D)')*\s*\))",
        _re.IGNORECASE,
    ),
    _re.compile(r"\bschema_id\s*=\s*SCHEMA_ID\s*\([^)]*\)", _re.IGNORECASE),
)
_SYS_ALIAS_BINDING = _re.compile(
    r"\bsys\s*\.\s*(?P<view>check_constraints|foreign_keys|key_constraints|default_constraints|tables|schemas)\s+(?:AS\s+)?(?P<alias>\w+)\b",
    _re.IGNORECASE,
)
_ALIAS_NAME_EQ = _re.compile(
    r"\b(?P<alias>\w+)\s*\.\s*(?:name|\[name\])\s*=\s*N?'(?P<val>[^']+)'",
    _re.IGNORECASE,
)


def _qualified_obj(obj: str) -> tuple[str, str]:
    """Split an OBJECT_ID('sch.Tbl') argument into raw (schema, table) names; a missing
    schema qualifier defaults to the Flyway macro (MJ's default schema)."""
    toks = _IDENT_TOKEN.findall(obj)
    names = [t[1:-1] if t[:1] in ("[", '"') else t for t in toks]
    table = names[-1] if names else obj
    schema = names[-2] if len(names) >= 2 else FLYWAY_MACRO
    return schema, table


def _guard_schema_ident(raw_schema: str) -> str:
    """Format `raw_schema` as a PostgreSQL `to_regnamespace`/`to_regclass` schema identifier
    embedded inside a single-quoted SQL string literal, matching how DDL emits that schema:
      - exact or composed schema macro (`_macro_ident` hit) → unquoted (PG folds after substitution)
      - active default/core schema (`--schema` / `--core-schema`) → `_quote_pg_schema_ident` (H9)
      - other literal schema name → double-quoted (`"` doubled) so PG preserves exact case
    Single quotes are doubled for safe embedding inside `'...'`."""
    macro = _macro_ident(raw_schema)
    if macro is not None:
        ident = macro
    elif _DEFAULT_SCHEMA and raw_schema.lower() == _DEFAULT_SCHEMA:
        ident = _quote_pg_schema_ident(_DEFAULT_SCHEMA_RAW)
    elif _CORE_SCHEMA and raw_schema.lower() == _CORE_SCHEMA:
        ident = _quote_pg_schema_ident(_CORE_SCHEMA_RAW)
    else:
        ident = '"' + raw_schema.replace('"', '""') + '"'
    return ident.replace("'", "''")


def _guard_regclass_arg(raw_schema: str, raw_obj: str) -> str:
    """Format `(raw_schema, raw_obj)` for `to_regclass('...')`, matching DDL quoting for both."""
    sch_ident = _guard_schema_ident(raw_schema)
    obj_ident = ('"' + raw_obj.replace('"', '""') + '"').replace("'", "''")
    return f"{sch_ident}.{obj_ident}"


def _guard_schema_subquery(raw_schema: str) -> str:
    """Resolve `raw_schema` to its stored `pg_namespace.nspname` via `to_regnamespace`.
    Keep the `pg_namespace` subquery — never shorten to `to_regnamespace(...)::text`, because
    the `::text` cast re-quotes mixed-case names (e.g. `"__mj_UDT"`), which never equals
    `information_schema.columns.table_schema` or `pg_indexes.schemaname`."""
    return f"(SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace('{_guard_schema_ident(raw_schema)}'))"


def _sys_guard_residue_ok(cond: str, allow_join: bool = False) -> bool:
    """True when the guard's WHERE clause consists only of recognized predicates joined
    by AND — i.e. nothing semantically load-bearing would be dropped in translation."""
    parts = _re.split(r"\bWHERE\b", cond, maxsplit=1, flags=_re.IGNORECASE)
    if len(parts) != 2 or (not allow_join and _re.search(r"\bJOIN\b", cond, _re.IGNORECASE)):
        return False
    residue = parts[1]
    for p in _KNOWN_SYS_PREDS:
        residue = p.sub(" ", residue)
    return not _re.search(r"[=<>']|\b(?:OR|IN|LIKE|EXISTS|NOT|SELECT)\b", residue, _re.IGNORECASE)


def _extract_sys_object_types(cond: str, obj_type_arg: str) -> set[str]:
    """Extract uppercased SQL Server `sys.objects.type` codes from OBJECT_ID's 2nd arg and/or
    a `type = '...'` / `type IN (...)` predicate."""
    types: set[str] = set()
    if obj_type_arg:
        types.add(obj_type_arg.strip().upper())
    tm = _SYS_TYPE_PRED.search(cond)
    if tm:
        if tm.group("single"):
            types.add(tm.group("single").strip().upper())
        elif tm.group("list"):
            for lit in _re.findall(r"N?'([A-Za-z]+)'", tm.group("list")):
                types.add(lit.strip().upper())
    return types


def _pg_constraint_guard(
    exists: str,
    con_name: str,
    contype_clause: str,
    *,
    parent_schema: str | None = None,
    parent_table: str | None = None,
    con_schema: str | None = None,
) -> str:
    """Build a case-insensitive `pg_catalog.pg_constraint` existence check (#6252 item 4)."""
    con_lit = con_name.replace("'", "''")
    if parent_table is not None:
        sch = parent_schema or FLYWAY_MACRO
        scope = f"cls.oid = to_regclass('{_guard_regclass_arg(sch, parent_table)}')"
    else:
        sch = con_schema or FLYWAY_MACRO
        scope = f"con.connamespace = to_regnamespace('{_guard_schema_ident(sch)}')"
    return (
        f"{exists} (SELECT 1 FROM pg_catalog.pg_constraint con "
        f"JOIN pg_catalog.pg_class cls ON cls.oid = con.conrelid "
        f"WHERE {scope} AND LOWER(con.conname) = LOWER('{con_lit}'){contype_clause})"
    )


def _translate_joined_constraint_guard(cond: str, sys_tables: set[str], exists: str) -> str | None:
    """Translate `SELECT 1 FROM sys.<constraint_view> cc JOIN sys.tables t ... JOIN sys.schemas s ...
    WHERE s.name = ... AND t.name = ... AND cc.name = ...` to `pg_catalog.pg_constraint`."""
    cviews = sys_tables - {"tables", "schemas"}
    if len(cviews) != 1 or not {"tables", "schemas"}.issubset(sys_tables):
        return None
    cview = next(iter(cviews))
    if cview not in _SYS_CONSTRAINT_VIEWS:
        return None
    if not _sys_guard_residue_ok(cond, allow_join=True):
        return None
    from_part, where_part = _re.split(r"\bWHERE\b", cond, maxsplit=1, flags=_re.IGNORECASE)
    aliases: dict[str, str] = {}
    for bm in _SYS_ALIAS_BINDING.finditer(from_part):
        aliases[bm.group("view").lower()] = bm.group("alias").lower()
    if not {cview, "tables", "schemas"}.issubset(aliases):
        return None
    vals = {am.group("alias").lower(): am.group("val") for am in _ALIAS_NAME_EQ.finditer(where_part)}
    con_name = vals.get(aliases[cview])
    tbl_name = vals.get(aliases["tables"])
    sch_name = vals.get(aliases["schemas"])
    if not (con_name and tbl_name and sch_name):
        return None
    return _pg_constraint_guard(
        exists,
        con_name,
        _SYS_CONSTRAINT_VIEWS[cview],
        parent_schema=sch_name,
        parent_table=tbl_name,
    )


def _translate_sys_guard(cond: str, neg: bool) -> str | None:
    """Translate the common SQL-Server catalog guard conditions to a full PG predicate
    (the text between `IF` and `THEN`). Handled shapes:
      * sys.columns + OBJECT_ID(tbl) + name='col' → EXISTS (information_schema.columns …)
      * sys.tables / sys.objects table existence  → to_regclass(…) IS [NOT] NULL
      * sys.indexes + OBJECT_ID(tbl) + name='idx' → EXISTS (pg_indexes …)
      * sys.check_constraints / key_constraints / foreign_keys / default_constraints
        and sys.objects constraint types ('C','F','UQ','PK','D') → EXISTS (pg_constraint …)
    Returns None when the shape isn't confidently recognized — the caller then routes the
    whole IF block to unhandled rather than emitting sys.* references PG rejects."""
    sys_tables = {t.lower() for t in _SYS_TABLE.findall(cond)}
    obj = _OBJECT_ID_ARG.search(cond)
    obj_pred = _OBJECT_ID_PRED.search(cond)
    name = _NAME_EQ.search(cond)
    exists = "NOT EXISTS" if neg else "EXISTS"
    # Joined constraint guard (`sys.check_constraints cc JOIN sys.tables t JOIN sys.schemas s`).
    if _re.search(r"\bJOIN\b", cond, _re.IGNORECASE):
        return _translate_joined_constraint_guard(cond, sys_tables, exists)
    if not _sys_guard_residue_ok(cond):
        return None
    if sys_tables == {"columns"} and obj and name:
        sch, tbl = _qualified_obj(obj.group("obj"))
        tbl_lit = tbl.replace("'", "''")
        col_lit = name.group("name").replace("'", "''")
        return (
            f"{exists} (SELECT 1 FROM information_schema.columns WHERE table_schema = {_guard_schema_subquery(sch)} "
            f"AND table_name = '{tbl_lit}' AND column_name = '{col_lit}')"
        )
    if sys_tables == {"indexes"} and obj and name:
        sch, tbl = _qualified_obj(obj.group("obj"))
        tbl_lit = tbl.replace("'", "''")
        idx_lit = name.group("name").replace("'", "''")
        return (
            f"{exists} (SELECT 1 FROM pg_indexes WHERE schemaname = {_guard_schema_subquery(sch)} "
            f"AND tablename = '{tbl_lit}' AND indexname = '{idx_lit}')"
        )
    if len(sys_tables) == 1 and next(iter(sys_tables)) in _SYS_CONSTRAINT_VIEWS and obj:
        cview = next(iter(sys_tables))
        contype_clause = _SYS_CONSTRAINT_VIEWS[cview]
        col_lhs = (obj_pred.group("col") or "").lower() if obj_pred else ""
        if col_lhs.endswith("parent_object_id"):
            if not name:
                return None
            sch, tbl = _qualified_obj(obj.group("obj"))
            return _pg_constraint_guard(
                exists,
                name.group("name"),
                contype_clause,
                parent_schema=sch,
                parent_table=tbl,
            )
        sch, con_name = _qualified_obj(obj.group("obj"))
        return _pg_constraint_guard(exists, con_name, contype_clause, con_schema=sch)
    if sys_tables == {"objects"} and obj:
        types = _extract_sys_object_types(cond, obj.group("type") or "")
        if not types:
            return None
        if types == {"U"}:
            sch, tbl = _qualified_obj(obj.group("obj"))
            return f"to_regclass('{_guard_regclass_arg(sch, tbl)}') IS {'NULL' if neg else 'NOT NULL'}"
        if types.issubset(_SYS_OBJECT_CONSTRAINT_CONTYPES):
            mapped = [_SYS_OBJECT_CONSTRAINT_CONTYPES[t] for t in sorted(types)]
            if any(m is None for m in mapped):
                contype_clause = ""
            elif len(mapped) == 1:
                contype_clause = f" AND con.contype = '{mapped[0]}'"
            else:
                quoted = ", ".join(f"'{m}'" for m in mapped)
                contype_clause = f" AND con.contype IN ({quoted})"
            col_lhs = (obj_pred.group("col") or "").lower() if obj_pred else ""
            if col_lhs.endswith("parent_object_id"):
                if not name:
                    return None
                sch, tbl = _qualified_obj(obj.group("obj"))
                return _pg_constraint_guard(
                    exists,
                    name.group("name"),
                    contype_clause,
                    parent_schema=sch,
                    parent_table=tbl,
                )
            sch, con_name = _qualified_obj(obj.group("obj"))
            return _pg_constraint_guard(exists, con_name, contype_clause, con_schema=sch)
        return None
    if sys_tables == {"tables"} and (obj or name):
        if obj:
            sch, tbl = _qualified_obj(obj.group("obj"))
        else:
            tbl = name.group("name")
            ms = _re.search(r"\bSCHEMA_ID\s*\(\s*N?'([^']+)'\s*\)", cond, _re.IGNORECASE)
            sch = ms.group(1) if ms else FLYWAY_MACRO
        return f"to_regclass('{_guard_regclass_arg(sch, tbl)}') IS {'NULL' if neg else 'NOT NULL'}"
    return None


def _transpile_if_exists_begin(m: _IfExistsMatch) -> tuple[str, list[dict], list[dict]]:
    """IF [NOT] EXISTS(<sel>) BEGIN <body> END → PG DO $$ … IF … THEN … END IF; … $$;
    Returns (sql, unhandled, dropped) — see _transpile_plain for the accounting contract."""
    raw_body = m.group("body").strip()
    # Idempotent seed of schema-derived metadata → drop; CodeGen regenerates it.
    if _METADATA_TABLES.search(raw_body):
        return "", [], [{"kind": "IF-GUARD-METADATA", "snippet": _gap_snippet(m.group(0))}]
    # Extended-property comment dance: a guard whose body consists EXCLUSIVELY of
    # sp_add/dropextendedproperty EXECs (plus PRINT/comment noise) is SQL-Server-only —
    # PG `COMMENT ON … IS …` overwrites unconditionally and `mj codegen` re-syncs every
    # MS_Description from EntityField.Description, so the drop-then-re-add dance is a
    # no-op on PG. Drop the whole guard. A body that ALSO carries real statements (e.g.
    # a guarded INSERT before the EXEC) is NOT dropped — it flows through the normal
    # path below, where the extprop-aware segment walker handles the mix.
    if _SP_EXTPROP.search(raw_body) or _SP_DROPEXTPROP.search(raw_body):
        rest = _SP_DROPEXTPROP.sub("", _SP_EXTPROP.sub("", raw_body))
        leftover = [
            s for s in _split_top_level_statements(rest)
            if _strip_leading_sql_comments(s).strip(" \t\r\n;")
            and not _re.match(r"\s*PRINT\b", _strip_leading_sql_comments(s), _re.IGNORECASE)
        ]
        if not leftover:
            return "", [], [{"kind": "IF-GUARD-EXTPROP", "snippet": _gap_snippet(m.group(0))}]
    neg = "NOT " if m.group("neg") else ""
    cond_raw = m.group("cond").strip()
    u1: list[dict] = []
    d1: list[dict] = []
    # SS catalog guards (sys.* / OBJECT_ID()) fail at apply on PG — translate the common
    # shapes; anything unrecognized is reported whole, never emitted as sys.* SQL.
    if _SYS_CATALOG_REF.search(cond_raw):
        cond_full = _translate_sys_guard(cond_raw, bool(m.group("neg")))
        if cond_full is None:
            return "", [{"kind": "IF-EXISTS-BEGIN", "snippet": _gap_snippet(m.group(0))}], []
    else:
        cond_sql, u1, d1 = _transpile_plain(cond_raw)
        cond_inner = cond_sql.rstrip(";").strip()
        cond_full = f"{neg}EXISTS ({cond_inner})" if cond_inner else None
    # Guard blocks (IF EXISTS(...) BEGIN RAISERROR('conflict') END) → RAISE EXCEPTION — but ONLY
    # when RAISERROR is the sole governed statement. A body pairing it with real statements (e.g.
    # RAISERROR(...) then INSERT ...) cannot collapse to one RAISE (which aborts) without silently
    # dropping the siblings; report the whole guard unhandled so it is hand-authored (#3252 review).
    rr = _RAISERROR.search(raw_body)
    if rr and _raiserror_has_siblings(raw_body):
        return "", (u1 + [{"kind": "IF-EXISTS-BEGIN", "snippet": _gap_snippet(m.group(0))}]), d1
    if rr:
        msg = rr.group(1)
        msg = _pg_string(_unquote_tsql_string(msg)) if msg.lstrip("Nn").startswith("'") else "'migration guard failed'"
        body_sql, u2, d2 = f"RAISE EXCEPTION {msg};", [], []
    else:
        body_sql, u2, d2 = _transpile_extprop_segment(
            raw_body,
            in_if_exists_guard=not bool(m.group("neg")),
            in_do_block=True,
        )
    if not cond_full or not body_sql.strip():
        return "", (u1 + u2 + [{"kind": "IF-EXISTS-BEGIN", "snippet": _gap_snippet(m.group(0))}]), (d1 + d2)
    # PostgreSQL refuses CREATE INDEX on a table carrying pending (deferred) trigger events:
    #   cannot CREATE INDEX "Entity" because it has pending trigger events
    # A migration that seeds FK-bearing rows and then indexes the REFERENCED table hits this,
    # because the FK checks queued by those inserts are still outstanding for COMMIT. SQL Server
    # has no equivalent restriction, so the T-SQL original is perfectly legal and the failure
    # appears only after conversion — and only at apply time, never in the converter's summary.
    # Flushing first is semantically free: SET CONSTRAINTS ALL IMMEDIATE runs the deferred checks
    # now instead of at COMMIT, so anything that would have failed still fails, just earlier and
    # attached to a clearer statement. Emitted only when the guarded body actually creates an
    # index, so ordinary guards are unchanged.
    # The flush is a TOP-LEVEL statement, deliberately outside the DO block. SET CONSTRAINTS is
    # transaction-scoped, and issuing it inside plpgsql does not clear events already queued by
    # earlier statements in the migration — verified live: emitting it inside the block left the
    # apply still failing with the same error. The committed ledger already uses the statement-level
    # form for exactly this purpose (see V202608042204__APIKey_Scope_RowFilterID.pg.sql), so this
    # matches shipped precedent rather than inventing a second convention.
    flush = (
        "-- Flush any pending deferred trigger events from prior DML so the index DDL below can proceed.\n"
        "SET CONSTRAINTS ALL IMMEDIATE;\n"
        if _re.search(r"\bCREATE\s+(?:UNIQUE\s+)?INDEX\b", body_sql, _re.IGNORECASE)
        else ""
    )
    do = (
        f"{flush}"
        "DO $$\nBEGIN\n"
        f"  IF {cond_full} THEN\n"
        f"    {body_sql.strip()}\n"
        "  END IF;\nEND $$;"
    )
    return do, (u1 + u2), (d1 + d2)


_PG_ROUTINE_DCL = _re.compile(
    r"^\s*(?P<verb>GRANT|REVOKE)\s+EXECUTE\s+ON\s+ROUTINE\s+\S.*?(?<=\S)\s+(?P<prep>TO|FROM)\s+"
    r"(?P<principals>\S[^;]*?)(?<=\S)\s*(?:;\s*)?$",
    _re.IGNORECASE | _re.DOTALL,
)


def _transpile_if_object_id_dcl(m: _IfObjectIdDclMatch) -> tuple[str, list[dict], list[dict]]:
    """Transpile `IF OBJECT_ID('schema.obj', 'U'|'V'|'P') IS NOT NULL BEGIN <GRANT/REVOKE...> END`
    into an existence- and exception-guarded PostgreSQL DO block.
      - Tables/Views ('U', 'V', ''): checks `to_regclass('schema."obj"') IS NOT NULL` and wraps
        each GRANT/REVOKE in a sub-block catching `undefined_object` / `undefined_table`.
      - Routines ('P', 'FN', 'TF', 'IF', 'PC'): loops over every matching `pg_catalog.pg_proc`
        signature (`p.oid::regprocedure`) so overloaded or absent routines never fail hard."""
    sch, obj_name = _qualified_obj(m.obj)
    obj_type = m.obj_type
    raw_stmts = [
        _strip_leading_sql_comments(s).strip(" \t\r\n;")
        for s in _split_top_level_statements(m.body)
    ]
    raw_stmts = [s for s in raw_stmts if s]

    pg_stmts: list[str] = []
    unhandled: list[dict] = []
    dropped: list[dict] = []
    for raw in raw_stmts:
        s, u, d = _transpile_plain(raw + ";", pretty=False)
        unhandled.extend(u)
        dropped.extend(d)
        for piece in [p.strip() for p in s.split(";") if p.strip()]:
            pg_stmts.append(piece)

    if not pg_stmts or unhandled:
        return "", (unhandled or [{"kind": "IF-OBJECT-ID-DCL", "snippet": _gap_snippet(m.group(0))}]), dropped

    sch_ident = _guard_schema_ident(sch)
    name_lit = obj_name.replace("'", "''")

    if obj_type in ("P", "FN", "TF", "IF", "PC"):
        exec_lines: list[str] = []
        for stmt in pg_stmts:
            rm = _PG_ROUTINE_DCL.match(stmt)
            if not rm:
                return "", [{"kind": "IF-OBJECT-ID-DCL", "snippet": _gap_snippet(stmt)}], dropped
            verb = rm.group("verb").upper()
            prep = rm.group("prep").upper()
            principals = " ".join(rm.group("principals").split())
            tpl = f"{verb} EXECUTE ON ROUTINE %s {prep} {principals}".replace("'", "''")
            exec_lines.append(
                f"    BEGIN EXECUTE format('{tpl}', r.sig); EXCEPTION WHEN undefined_object THEN NULL; END;"
            )
        body_lines = "\n".join(exec_lines)
        do = (
            "DO $$\n"
            "DECLARE\n"
            "  r RECORD;\n"
            "BEGIN\n"
            "  FOR r IN\n"
            "    SELECT p.oid::regprocedure AS sig\n"
            "    FROM pg_catalog.pg_proc p\n"
            "    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace\n"
            f"    WHERE n.oid = to_regnamespace('{sch_ident}') AND p.proname = '{name_lit}'\n"
            "  LOOP\n"
            f"{body_lines}\n"
            "  END LOOP;\n"
            "END $$;"
        )
        return do, unhandled, dropped

    guarded_lines = "\n".join(
        f"    BEGIN {stmt}; EXCEPTION WHEN undefined_object OR undefined_table THEN NULL; END;"
        for stmt in pg_stmts
    )
    do = (
        "DO $$\n"
        "BEGIN\n"
        f"  IF to_regclass('{_guard_regclass_arg(sch, obj_name)}') IS NOT NULL THEN\n"
        f"{guarded_lines}\n"
        "  END IF;\n"
        "END $$;"
    )
    return do, unhandled, dropped


def _load_extra_col_entries(file_env_key: str, inline_env_key: str) -> set[tuple[str, str, str]]:
    """Load `[[table, col], …]` or `[[table, col, schema], …]` JSON entries from file or env,
    canonicalizing schema aliases via `_canonical_schema` (H11).
    M21: Never silently swallow missing/unreadable files or malformed JSON — raise explicitly so
    the subprocess fails non-zero and the caller cannot emit uncoerced BIT/INT SQL."""
    raw = None
    source_label = ""
    fpath = _os.environ.get(file_env_key)
    if fpath:
        source_label = f"{file_env_key} ({fpath})"
        try:
            with open(fpath, "r", encoding="utf-8") as _f:
                raw = _f.read()
        except OSError as exc:
            raise RuntimeError(f"Failed to read {source_label}: {exc}") from exc
    elif _os.environ.get(inline_env_key):
        source_label = inline_env_key
        raw = _os.environ.get(inline_env_key)
    out: set[tuple[str, str, str]] = set()
    if raw is not None:
        if not raw.strip():
            raise ValueError(f"Empty JSON payload in {source_label}")
        try:
            parsed = _json.loads(raw)
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"Invalid JSON in {source_label}: {exc}") from exc
        if not isinstance(parsed, list):
            raise ValueError(f"Expected JSON array in {source_label}, got {type(parsed).__name__}")
        for idx, item in enumerate(parsed):
            if not isinstance(item, (list, tuple)) or len(item) not in (2, 3):
                raise ValueError(f"Invalid column registry entry at index {idx} in {source_label}: {item!r}")
            t = str(item[0]).lower()
            c = str(item[1]).lower()
            s = _canonical_schema(str(item[2])) if len(item) >= 3 and item[2] else ""
            if t and c:
                out.add((s, t, c))
    return out


def _load_extra_table_cols_entries(file_env_key: str, inline_env_key: str) -> dict[tuple[str, str], list[str]]:
    """M20 + M21: Load ordered, original-case cross-file table column lists
    `[[table, [col1, col2, ...]], ...]` or `[[table, [col1, col2, ...], schema], ...]` from file
    or env, raising explicitly on unreadable files or invalid JSON."""
    raw = None
    source_label = ""
    fpath = _os.environ.get(file_env_key)
    if fpath:
        source_label = f"{file_env_key} ({fpath})"
        try:
            with open(fpath, "r", encoding="utf-8") as _f:
                raw = _f.read()
        except OSError as exc:
            raise RuntimeError(f"Failed to read {source_label}: {exc}") from exc
    elif _os.environ.get(inline_env_key):
        source_label = inline_env_key
        raw = _os.environ.get(inline_env_key)
    out: dict[tuple[str, str], list[str]] = {}
    if raw is not None:
        if not raw.strip():
            raise ValueError(f"Empty JSON payload in {source_label}")
        try:
            parsed = _json.loads(raw)
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"Invalid JSON in {source_label}: {exc}") from exc
        if not isinstance(parsed, list):
            raise ValueError(f"Expected JSON array in {source_label}, got {type(parsed).__name__}")
        for idx, item in enumerate(parsed):
            if (
                not isinstance(item, (list, tuple))
                or len(item) not in (2, 3)
                or not isinstance(item[0], str)
                or not isinstance(item[1], list)
                or not all(isinstance(c, str) for c in item[1])
            ):
                raise ValueError(f"Invalid table-columns registry entry at index {idx} in {source_label}: {item!r}")
            t = item[0].lower()
            s = _canonical_schema(str(item[2])) if len(item) >= 3 and item[2] else ""
            if t:
                out[(s, t)] = list(item[1])
    return out


def mj_transpile(
    sql: str,
    *,
    pretty: bool = True,
    identify: bool = True,
    default_schema: str | None = None,
    core_schema: str | None = None,
) -> dict:
    """
    Transpile SS T-SQL (Category-B DDL/DML) to MJ-flavored PostgreSQL via the AST.

    Handles three fixed-shape envelopes sqlglot can't parse — `sp_addextendedproperty`
    (→ COMMENT ON), `IF [NOT] EXISTS(...) BEGIN ... END` (→ DO $$ ... $$), and GO
    batch separators — by recognizing the envelope structurally and routing the real
    SQL inside through the AST dialect. Anything still unparseable is *reported* in
    "unhandled" rather than emitted as invalid passthrough.
    """
    out: list[str] = []
    unhandled: list[dict] = []

    global _BIT_COLS, _NON_BIT_COLS, _NUMERIC_COLS, _CORE_BIT_COLS, _TABLE_COLS_ORDER
    global _DEFAULT_SCHEMA, _DEFAULT_SCHEMA_RAW, _CORE_SCHEMA, _CORE_SCHEMA_RAW
    global _UNHANDLED_UPDATE_TABLES, _INCREMENTAL_SCHEMA_MODE
    _UNHANDLED_UPDATE_TABLES = set()
    prev_default_schema = _DEFAULT_SCHEMA
    prev_default_schema_raw = _DEFAULT_SCHEMA_RAW
    prev_core_schema = _CORE_SCHEMA
    prev_core_schema_raw = _CORE_SCHEMA_RAW
    _DEFAULT_SCHEMA_RAW = _normalize_schema_alias_raw(
        default_schema if default_schema is not None else _os.environ.get("MJ_DEFAULT_SCHEMA")
    )
    _DEFAULT_SCHEMA = _DEFAULT_SCHEMA_RAW.lower()
    _CORE_SCHEMA_RAW = _normalize_schema_alias_raw(
        core_schema if core_schema is not None else _os.environ.get("MJ_CORE_SCHEMA")
    )
    _CORE_SCHEMA = _CORE_SCHEMA_RAW.lower()

    extra_bit = _load_extra_col_entries("MJ_EXTRA_BIT_COLS_FILE", "MJ_EXTRA_BIT_COLS")
    extra_non_bit = _load_extra_col_entries("MJ_EXTRA_NON_BIT_COLS_FILE", "MJ_EXTRA_NON_BIT_COLS")
    extra_numeric = _load_extra_col_entries("MJ_EXTRA_NUMERIC_COLS_FILE", "MJ_EXTRA_NUMERIC_COLS")
    core_bit = _load_extra_col_entries("MJ_CORE_BIT_COLS_FILE", "MJ_CORE_BIT_COLS")
    _TABLE_COLS_ORDER = _load_extra_table_cols_entries("MJ_EXTRA_TABLE_COLS_FILE", "MJ_EXTRA_TABLE_COLS")
    _BIT_COLS = set(extra_bit)
    _NUMERIC_COLS = set(extra_numeric)
    _NON_BIT_COLS = set(extra_non_bit) | _NUMERIC_COLS
    # M30: Fallback core boolean columns never override explicit non-bit / numeric entries.
    _CORE_BIT_COLS = {k for k in core_bit if k not in _NON_BIT_COLS and k not in _BIT_COLS}

    # M18: ALWAYS apply in-file DDL deltas strictly in statement order (including additive
    # `ALTER TABLE ADD`) so later DDL never leaks backward into earlier DML / `SELECT *` expansions.
    _INCREMENTAL_SCHEMA_MODE = True

    dropped: list[dict] = []
    try:
        for batch in _GO_SPLIT.split(sql):
            if not batch.strip():
                continue
            out_sql, u, d = _transpile_batch(batch, pretty)
            out.extend(out_sql)
            unhandled.extend(u)
            dropped.extend(d)
    finally:
        _INCREMENTAL_SCHEMA_MODE = False
        _DEFAULT_SCHEMA = prev_default_schema
        _DEFAULT_SCHEMA_RAW = prev_default_schema_raw
        _CORE_SCHEMA = prev_core_schema
        _CORE_SCHEMA_RAW = prev_core_schema_raw

    # Final safety net: schema macros are protected to word sentinels by a blanket text
    # replace before parsing, and restored at the AST level in identifier_sql (identifier
    # position) and literal_sql (string-literal content). Anything sqlglot carries as
    # opaque text — chiefly trailing `/* … */` comments attached to a statement — never
    # passes through either hook, so a sentinel can survive there. Restoring them in the
    # emitted SQL guarantees neither `__mj_flyway_default_schema__` nor
    # `__mj_flyway_mjschema__` ever leaks into output. Text-level, post-AST.
    out = [_restore_schema_macros(s) for s in out]
    # Same restoration for the gap report — snippets are shown to humans/LLMs and must
    # read as the original macro, not the internal sentinel.
    unhandled = [
        {**u, "snippet": _restore_schema_macros(u["snippet"])}
        for u in unhandled
    ]
    dropped = [
        {**d, "snippet": _restore_schema_macros(d["snippet"])}
        for d in dropped
    ]

    # `dropped` lists every INTENTIONALLY-discarded statement (batch-control noise, swallowed
    # routine `END`, metadata-guard drops, …) so the TS/CLI reconciliation layer (issue #3252
    # Phase 3) can account for what the dialect discarded. Backward-compatible: existing
    # consumers read only `sql`/`unhandled`.
    return {"sql": out, "unhandled": unhandled, "dropped": dropped}


# Baseline extended-property EXECs come wrapped in per-statement error handling:
#   BEGIN TRY <EXEC sp_addextendedproperty …> END TRY
#   BEGIN CATCH DECLARE @msg…; SELECT @msg=ERROR_MESSAGE()…; RAISERROR(…); SET NOEXEC ON END CATCH
# The TRY/CATCH delimiters are dropped as batch noise downstream, but the CATCH-body
# DECLARE/SELECT would surface as bogus "unhandled" procedural leaks. Strip a CATCH
# block only when its body is purely that plumbing — anything substantive stays put
# and is transpiled/reported by the batch walk.
_CATCH_BLOCK = _re.compile(r"BEGIN\s+CATCH\b(?P<body>.*?)\bEND\s+CATCH\b\s*;?", _re.IGNORECASE | _re.DOTALL)
_CATCH_NOISE_STMT = _re.compile(r"^\s*(DECLARE\b|SELECT\s+@|RAISERROR\s*\(|PRINT\b|SET\s+NOEXEC\b|THROW\b)", _re.IGNORECASE)


def _strip_catch_noise(batch: str) -> str:
    """Remove BEGIN CATCH…END CATCH wrappers whose body is purely error-reporting
    plumbing (DECLARE / SELECT @x=ERROR_*() / RAISERROR / PRINT / SET NOEXEC / THROW)."""
    def repl(m: "_re.Match") -> str:
        stmts = [s for s in _split_top_level_statements(m.group("body")) if _strip_leading_sql_comments(s).strip(" \t\r\n;")]
        return "" if all(_CATCH_NOISE_STMT.match(_strip_leading_sql_comments(s)) for s in stmts) else m.group(0)
    return _CATCH_BLOCK.sub(repl, batch)


_UNSET = object()  # "finder not yet run", distinct from a finder returning None (no match)


def _next_match(cache: dict, key: str, finder, batch: str, pos: int):
    """Memoized "next match at/after pos" for the batch walker. A cached match with
    start() >= pos is reused; a cached None is STICKY (a finder that found nothing from a
    lower pos finds nothing from a higher one); a finder is re-run only after pos advances
    PAST its last hit. Without this, the walker re-scans the whole batch with every finder on
    every iteration — O(statements × batch length), which on 50 MB baselines with thousands of
    sp_addextendedproperty envelopes turns the Python-level `_find_routine_envelope` scan into
    an O(N²) hang. With it, each finder runs O(number of its matches)."""
    cached = cache.get(key, _UNSET)
    if cached is _UNSET or (cached is not None and cached.start() < pos):
        cache[key] = finder(batch, pos)
    return cache[key]


def _transpile_batch(batch: str, pretty: bool = False) -> tuple[list[str], list[dict], list[dict]]:
    """Scan one GO batch into envelope chunks + plain SQL, transpiling each in order.
    Returns (sql_list, unhandled, dropped) — see _transpile_plain for the accounting contract."""
    out: list[str] = []
    unhandled: list[dict] = []
    dropped: list[dict] = []

    # Extended-property batches: drop the SS error-handling plumbing around the EXECs
    # (see _strip_catch_noise), then let the walk below handle EVERYTHING in the batch —
    # a CREATE INDEX / INSERT sharing the batch must transpile, never silently vanish.
    if _SP_EXTPROP.search(batch) or _SP_DROPEXTPROP.search(batch):
        batch = _strip_catch_noise(batch)

    pos = 0
    cache: dict = {}  # memoizes each finder's next hit so the walk stays O(N) (see _next_match)
    masked = _atom_masked_spans(batch)  # M28: compute lexical mask ONCE per batch
    # Walk the batch, alternating between recognized envelopes and plain SQL gaps.
    while pos < len(batch):
        ext = _next_match(cache, "ext", _SP_EXTPROP.search, batch, pos)
        dxp = _next_match(cache, "dxp", _SP_DROPEXTPROP.search, batch, pos)
        ife = _next_match(cache, "ife", lambda t, p: _find_if_exists_begin(t, p, masked=masked), batch, pos)
        ifo = _next_match(cache, "ifo", lambda t, p: _find_if_object_id_dcl(t, p, masked=masked), batch, pos)
        rtn = _next_match(cache, "rtn", _find_routine_envelope, batch, pos)
        nxt = min([m for m in (ext, dxp, ife, ifo, rtn) if m], key=lambda m: m.start(), default=None)
        if nxt is None:
            gap = batch[pos:]
            if gap.strip():
                s, u, d = _transpile_plain(gap, pretty)
                if s.strip():
                    out.append(s)
                unhandled.extend(u)
                dropped.extend(d)
            break
        gap = batch[pos:nxt.start()]
        if gap.strip():
            s, u, d = _transpile_plain(gap, pretty)
            if s.strip():
                out.append(s)
            unhandled.extend(u)
            dropped.extend(d)
        if nxt is ext:
            comment = _transpile_sp_addextendedproperty(nxt.group("args"))
            if comment:
                out.append(comment)
            elif comment is None:  # a genuine failure to transpile the envelope — report it
                unhandled.append({"kind": "sp_addextendedproperty", "snippet": _gap_snippet(nxt.group(0))})
            else:  # "" — an intentional CodeGen-object comment skip: RECORD it as a drop so every
                # empty result is accounted for and a real drop can never hide here (issue #3252 P2)
                dropped.append({"kind": "sp_addextendedproperty-codegen-skip", "snippet": _gap_snippet(nxt.group(0))})
        elif nxt is dxp:
            comment = _transpile_sp_dropextendedproperty(nxt.group("args"))
            if comment:
                out.append(comment)
            elif comment is None:
                unhandled.append({"kind": "sp_dropextendedproperty", "snippet": _gap_snippet(nxt.group(0))})
            else:  # "" — intentional CodeGen-object skip, accounted as a drop (issue #3252 P2)
                dropped.append({"kind": "sp_dropextendedproperty-codegen-skip", "snippet": _gap_snippet(nxt.group(0))})
        elif nxt is rtn:
            # A hand-written CREATE PROCEDURE/FUNCTION/TRIGGER can't be auto-transpiled to PG
            # (different procedural language + delimiter syntax). Report the routine WHOLE as
            # ONE gap and emit NOTHING for it — this is the containment that stops body
            # statements from escaping as top-level migration SQL (issue #3252 bugs #3/#4:
            # a body UPDATE running table-wide at apply time, a dangling END emitting as a
            # transaction-ending COMMIT, cursor fragments emitting as invalid PG). MJ's own
            # CodeGen routines are regenerated by the bake path, never routed through here.
            unhandled.append({"kind": f"CREATE-{rtn.kind}", "snippet": rtn.snippet})
        elif nxt is ifo:
            do, u, d = _transpile_if_object_id_dcl(nxt)
            if do.strip():
                out.append(do)
            unhandled.extend(u)
            dropped.extend(d)
        else:
            do, u, d = _transpile_if_exists_begin(nxt)
            if do.strip():
                out.append(do)
            unhandled.extend(u)
            dropped.extend(d)
        pos = nxt.end()
    return out, unhandled, dropped


if __name__ == "__main__":
    import sys, json
    _DEFAULT_SCHEMA_RAW = _normalize_schema_alias_raw(_os.environ.get("MJ_DEFAULT_SCHEMA"))
    _DEFAULT_SCHEMA = _DEFAULT_SCHEMA_RAW.lower()
    _CORE_SCHEMA_RAW = _normalize_schema_alias_raw(_os.environ.get("MJ_CORE_SCHEMA"))
    _CORE_SCHEMA = _CORE_SCHEMA_RAW.lower()
    if "--collect-bitcols" in sys.argv:
        # Emit [[table, col], …] (unqualified) or [[table, col, schema], …] (schema-qualified)
        # for every BIT/BOOLEAN column remaining after applying DDL in piped SQL.
        cols = [
            ([t, c, s] if s else [t, c])
            for (s, t, c) in sorted(_collect_bit_columns(sys.stdin.read()))
        ]
        print(json.dumps(cols))
    elif "--collect-col-deltas" in sys.argv:
        # M20: Emit ordered [[op, table, colOrigCase, schema], …] DDL mutations including
        # `create_table` resets and original-case column names so cross-file consumers can
        # reconstruct both column types and exact column order for `SELECT *` expansion.
        orig_deltas: list[tuple[str, str, str, str]] = []
        _collect_schema_column_deltas_with_meta(sys.stdin.read(), orig_out=orig_deltas)
        print(json.dumps([list(d) for d in orig_deltas]))
    else:
        result = mj_transpile(sys.stdin.read())
        print(json.dumps(result, indent=2))
