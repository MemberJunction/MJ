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


def _rewrite_insert_booleans(node: exp.Expression) -> exp.Expression:
    """In `INSERT INTO t (…cols…) VALUES (…)` and `INSERT INTO t (…cols…) SELECT …`, coerce
    1/0 → TRUE/FALSE for any column known to be BIT/BOOLEAN (file-level + MJ_EXTRA_BIT_COLS
    registry). SS seeds bit columns with 1/0; PG won't implicitly cast integer → boolean, so
    the INSERT aborts."""
    if not isinstance(node, exp.Insert) or not isinstance(node.this, exp.Schema):
        return node
    tbl = node.this.this
    tname = tbl.name.lower() if isinstance(tbl, exp.Table) else None
    if not tname:
        return node
    cols = [c.name.lower() for c in node.this.expressions]
    bool_pos = [i for i, c in enumerate(cols) if (tname, c) in _BIT_COLS]
    if not bool_pos:
        return node
    values = node.expression
    if isinstance(values, exp.Values):
        for tup in values.expressions:
            if not isinstance(tup, exp.Tuple):
                continue
            for i in bool_pos:
                if i < len(tup.expressions):
                    v = tup.expressions[i]
                    if isinstance(v, exp.Literal) and not v.is_string and v.name in ("0", "1"):
                        tup.set("expressions", [
                            (exp.true() if v.name == "1" else exp.false()) if j == i else e
                            for j, e in enumerate(tup.expressions)
                        ])
    elif isinstance(values, exp.Select):
        exprs = list(values.expressions)
        changed = False
        for i in bool_pos:
            if i < len(exprs):
                v = exprs[i]
                if isinstance(v, exp.Literal) and not v.is_string and v.name in ("0", "1"):
                    exprs[i] = exp.true() if v.name == "1" else exp.false()
                    changed = True
                elif (
                    isinstance(v, exp.Alias)
                    and isinstance(v.this, exp.Literal)
                    and not v.this.is_string
                    and v.this.name in ("0", "1")
                ):
                    v.set("this", exp.true() if v.this.name == "1" else exp.false())
                    changed = True
        if changed:
            values.set("expressions", exprs)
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


def _update_alias_outer_join(stmt: exp.Update) -> bool:
    """True when the self-aliased `UPDATE alias … FROM Target AS alias JOIN …` shape uses an
    outer join that `_rewrite_update_outer_join` cannot rewrite (RIGHT/FULL/explicit OUTER).
    `_rewrite_update_from_alias` moves join ON conditions into WHERE, which is only sound for
    INNER joins, and the ctid self-join rewrite covers LEFT joins; anything else is reported."""
    frm = stmt.args.get(_UPDATE_FROM_KEY)
    tgt = stmt.this
    if not frm or not isinstance(frm.this, exp.Table) or not isinstance(tgt, exp.Table):
        return False
    base = frm.this
    joins = base.args.get("joins") or []
    if not base.alias or tgt.name != base.alias or not joins:
        return False
    return any(_is_outer_join(j) for j in joins) and not _left_joins_only(joins)


def _left_joins_only(joins: list) -> bool:
    """True when every outer join is a plain LEFT [OUTER] join (inner joins may sit beside them)."""
    for j in joins:
        side = (j.side or "").upper()
        if side in ("RIGHT", "FULL"):
            return False
        if (j.kind or "").upper() == "OUTER" and side != "LEFT":
            return False
    return True


def _rewrite_update_outer_join(node: exp.Expression) -> exp.Expression:
    """SS `UPDATE a SET a.c = … FROM T AS a LEFT JOIN o ON j WHERE w`
    → PG `UPDATE T AS a SET c = … FROM T AS a_mj LEFT JOIN o ON j' WHERE a.ctid = a_mj.ctid AND w`.

    PostgreSQL cannot name the target in FROM, and a join ON clause in FROM cannot reference the
    target. Joining a second copy of the target and pinning it to the updated row by `ctid` keeps
    the outer join's semantics (an anti-join `WHERE o.ID IS NULL` still matches the rows it did on
    SQL Server); references to the alias inside the joins move to the copy (#6538 item 2)."""
    if not isinstance(node, exp.Update):
        return node
    frm = node.args.get(_UPDATE_FROM_KEY)
    tgt = node.this
    if not frm or not isinstance(frm.this, exp.Table) or not isinstance(tgt, exp.Table):
        return node
    base = frm.this
    alias = base.alias
    joins = base.args.get("joins") or []
    if not alias or tgt.name != alias or not joins:
        return node
    if not any(_is_outer_join(j) for j in joins) or not _left_joins_only(joins):
        return node
    self_alias = f"{alias}_mj"
    new_target = base.copy()
    new_target.set("joins", None)
    node.set("this", new_target)
    copy_src = base.copy()
    copy_src.set("joins", None)
    copy_src.set("alias", exp.TableAlias(this=exp.to_identifier(self_alias)))
    new_joins = []
    for j in joins:
        jc = j.copy()
        for col in jc.find_all(exp.Column):
            if col.table == alias:
                col.set("table", exp.to_identifier(self_alias))
        new_joins.append(jc)
    copy_src.set("joins", new_joins)
    node.set(_UPDATE_FROM_KEY, exp.From(this=copy_src))
    pin = exp.EQ(this=exp.column("ctid", table=alias), expression=exp.column("ctid", table=self_alias))
    existing = node.args["where"].this if node.args.get("where") else None
    node.set("where", exp.Where(this=exp.And(this=pin, expression=existing) if existing is not None else pin))
    for assign in node.expressions:
        lhs = assign.this if isinstance(assign, exp.EQ) else None
        if isinstance(lhs, exp.Column) and lhs.table == alias:
            lhs.set("table", None)
    return node


def _rewrite_update_from_alias(node: exp.Expression) -> exp.Expression:
    """SS `UPDATE alias SET alias.c = … FROM Target AS alias [JOIN Other o ON j] WHERE w`
    → PG `UPDATE Target AS alias SET c = … FROM Other o WHERE j AND w`.
    PG forbids naming the target via an alias defined in FROM and forbids the alias
    qualifier on SET targets; the target's join condition must move to WHERE.
    INNER joins only — outer joins are routed to unhandled upstream (see
    `_update_alias_outer_join`)."""
    if not isinstance(node, exp.Update):
        return node
    frm = node.args.get(_UPDATE_FROM_KEY)
    tgt = node.this
    if not frm or not isinstance(frm.this, exp.Table) or not isinstance(tgt, exp.Table):
        return node
    base = frm.this
    base_alias = base.alias
    joins = base.args.get("joins") or []
    if not base_alias or tgt.name != base_alias or not joins:
        return node  # only the self-aliased-target + join shape
    if any(_is_outer_join(j) for j in joins):
        return node  # moving an outer ON to WHERE changes semantics — handled upstream
    # target ← the real FROM base table (alias preserved), stripped of its joins
    new_target = base.copy()
    new_target.set("joins", None)
    node.set("this", new_target)
    # ALL join ON conditions → WHERE; the joined tables become the new FROM. The
    # extra joins keep only their table source (CROSS JOIN) so their predicate isn't
    # duplicated between FROM and WHERE — WHERE alone carries it (inner semantics).
    conds = [j.args["on"].copy() for j in joins if j.args.get("on")]
    first = joins[0].this.copy()
    if len(joins) > 1:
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
    clauses = conds + ([existing] if existing else [])
    if clauses:
        combined = clauses[0]
        for c in clauses[1:]:
            combined = exp.And(this=combined, expression=c)
        node.set("where", exp.Where(this=combined))
    # strip the target-alias qualifier from SET LHS (PG: SET col = …, not alias.col = …)
    for assign in node.expressions:
        lhs = assign.this if isinstance(assign, exp.EQ) else None
        if isinstance(lhs, exp.Column) and lhs.table == base_alias:
            lhs.set("table", None)
    return node


# Cross-statement BIT-column registry, keyed (table_lower, column_lower). Built once
# per transpile pass by `_collect_bit_columns` because a `CHECK (BitCol = 1)` often lives
# in a separate `ALTER TABLE … ADD CONSTRAINT` whose target column was declared BIT in an
# earlier CREATE TABLE / ALTER ADD COLUMN batch (so single-statement context isn't enough).
_BIT_COLS: set[tuple[str, str]] = set()


def _table_name_of(stmt: exp.Expression) -> str | None:
    """Lower-cased name of the table a CREATE/ALTER/UPDATE/DELETE statement targets, if any.

    DML (UPDATE/DELETE) is included so the boolean-int rewriter can resolve a statement's
    target table against the BIT-column registry and coerce `bitcol = 1/0` → `TRUE/FALSE`
    in SET assignments and WHERE predicates — not just in CREATE/ALTER CHECK constraints.
    For UPDATE/DELETE the target lives in `stmt.this`; if that is an aliased subtree we fall
    back to the first Table node."""
    if isinstance(stmt, exp.Create):
        t = stmt.this.find(exp.Table) if stmt.this else None
    elif isinstance(stmt, (exp.Alter, exp.Update, exp.Delete)):
        t = stmt.this if isinstance(stmt.this, exp.Table) else stmt.find(exp.Table)
    else:
        t = None
    return t.name.lower() if isinstance(t, exp.Table) and t.name else None


def _collect_bit_columns(sql: str) -> set[tuple[str, str]]:
    """One pass over the whole file collecting (table, column) for every BIT column
    declared in a CREATE TABLE or ALTER ADD COLUMN — used to resolve boolean CHECKs
    that sit in separate ALTER statements."""
    out: set[tuple[str, str]] = set()
    protected = _protect_schema_macros(sql)
    # Parse per GO batch via the resilient splitter — a single unparseable statement
    # (common in baselines) must only drop itself, not wipe the registry for every
    # other table declared in the same batch.
    for batch in _GO_SPLIT.split(protected):
        if not batch.strip():
            continue
        for st, _raw in _parse_resilient(batch):
            if st is None:
                continue
            tbl = _table_name_of(st)
            if not tbl:
                continue
            for cd in st.find_all(exp.ColumnDef):
                if cd.kind is not None and cd.kind.this in (exp.DataType.Type.BIT, exp.DataType.Type.BOOLEAN):
                    out.add((tbl, cd.name.lower()))
    return out


def _boolean_columns_for(stmt: exp.Expression) -> set[str]:
    """Lower-cased names of columns in scope for `stmt` that are BIT/BOOLEAN: those declared
    in the statement itself, plus the `_BIT_COLS` registry entries (file-level declarations +
    cross-file baselines) for the statement's target table. Shared by the coercion pass and
    the residual self-check so both reason about the same type set."""
    cols = {
        cd.name.lower()
        for cd in stmt.find_all(exp.ColumnDef)
        if cd.kind is not None and cd.kind.this in (exp.DataType.Type.BIT, exp.DataType.Type.BOOLEAN)
    }
    tbl = _table_name_of(stmt)
    if tbl:
        cols |= {col for (t, col) in _BIT_COLS if t == tbl}
    return cols


def _unwrap_paren(x: exp.Expression) -> exp.Expression:
    while isinstance(x, exp.Paren):  # SS wraps the literal in parens: `IsActive = (1)`
        x = x.this
    return x


def _bool_literal(node: exp.Expression):
    """The paren-unwrapped node as exp.true()/false() if it is a `0`/`1` integer literal,
    else None. Used to decide whether a comparand should be coerced to a PG boolean."""
    node = _unwrap_paren(node)
    if isinstance(node, exp.Literal) and not node.is_string and node.name in ("0", "1"):
        return exp.true() if node.name == "1" else exp.false()
    return None


def _is_bool_col(node: exp.Expression, bool_cols: set[str]) -> bool:
    node = _unwrap_paren(node)
    return isinstance(node, exp.Column) and node.name.lower() in bool_cols


def _rewrite_boolean_int_comparisons(stmt: exp.Expression) -> exp.Expression:
    """Coerce `<bitcol> <op> 0/1` → `<bitcol> <op> TRUE/FALSE` for any column known to be
    BIT/BOOLEAN, in ANY syntactic context — CHECK, WHERE, SET assignment, JOIN ON — and across
    `=`, `<>`/`!=`, and `IN (…)`. After BIT→BOOLEAN, a `boolean = integer` comparison/assignment
    is a PG type error that aborts the statement; this is the single type-driven pass that
    prevents it everywhere rather than per-construct. Type-aware via `_boolean_columns_for`, so
    genuine integer columns (`Priority = 1`) are never touched."""
    bool_cols = _boolean_columns_for(stmt)
    if not bool_cols:
        return stmt

    def fix(node: exp.Expression) -> exp.Expression:
        # Equality / inequality, either operand order: `col = 1`, `0 <> col`, `col != 1`.
        if isinstance(node, (exp.EQ, exp.NEQ)):
            left, right = node.this, node.expression
            if _is_bool_col(left, bool_cols):
                lit = _bool_literal(right)
                if lit is not None:
                    return node.__class__(this=left, expression=lit)
            elif _is_bool_col(right, bool_cols):
                lit = _bool_literal(left)
                if lit is not None:
                    return node.__class__(this=lit, expression=right)
            return node
        # Set membership: `col IN (0, 1)` → `col IN (FALSE, TRUE)` (coerce only the 0/1 elems).
        if isinstance(node, exp.In) and _is_bool_col(node.this, bool_cols):
            exprs = node.args.get("expressions")
            if exprs:
                node.set("expressions", [(_bool_literal(e) or e) for e in exprs])
            return node
        return node

    return stmt.transform(fix)


def _residual_boolean_int(stmt: exp.Expression) -> list[str]:
    """Self-check: after coercion + the full rewrite pipeline, find any surviving
    `<bitcol> <op> 0/1` comparison/membership the coercion pass did not eliminate (e.g. an
    operator/shape it doesn't model — CASE switch, BETWEEN). These are exactly the
    `boolean = integer` errors that abort a PG migration, so they are surfaced as conversion
    gaps rather than emitted silently — making the converter's gap count behavioral, not just
    syntactic. Returns SQL snippets of each offending node."""
    bool_cols = _boolean_columns_for(stmt)
    if not bool_cols:
        return []
    hits: list[str] = []
    for node in stmt.walk():
        # Comparisons + membership the coercion pass targets (defence-in-depth — should be
        # empty after coercion, but proves it).
        if isinstance(node, (exp.EQ, exp.NEQ)):
            if (_is_bool_col(node.this, bool_cols) and _bool_literal(node.expression) is not None) or (
                _is_bool_col(node.expression, bool_cols) and _bool_literal(node.this) is not None
            ):
                hits.append(node.sql(dialect=MJPostgres))
        elif isinstance(node, exp.In) and _is_bool_col(node.this, bool_cols):
            if any(_bool_literal(e) is not None for e in (node.args.get("expressions") or [])):
                hits.append(node.sql(dialect=MJPostgres))
        # Shapes the coercion pass intentionally does NOT model — surface them so they are
        # hand-resolved instead of silently emitted as `boolean = integer`:
        #   CASE switch: `CASE bitcol WHEN 1 THEN …`  (implicit equality, no EQ node)
        elif isinstance(node, exp.Case) and node.this is not None and _is_bool_col(node.this, bool_cols):
            if any(_bool_literal(w.this) is not None for w in node.args.get("ifs", [])):
                hits.append(node.sql(dialect=MJPostgres))
        #   BETWEEN: `bitcol BETWEEN 0 AND 1`
        elif isinstance(node, exp.Between) and _is_bool_col(node.this, bool_cols):
            if _bool_literal(node.args.get("low")) is not None or _bool_literal(node.args.get("high")) is not None:
                hits.append(node.sql(dialect=MJPostgres))
    return hits


def _strip_national(node: exp.Expression) -> exp.Expression:
    """N'...' (exp.National) → plain string literal; PG has no N-prefixed literals."""
    if isinstance(node, exp.National):
        return exp.Literal.string(node.name)
    return node


def _strip_nulls_ordering(node: exp.Expression) -> exp.Expression:
    """sqlglot adds NULLS FIRST to ordered PK/index columns; drop it to match PG defaults."""
    if isinstance(node, exp.Ordered) and node.args.get("nulls_first") is not None:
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
    """True if pos falls within any (sorted, non-overlapping) masked span from _atom_masked_spans."""
    for s, e in spans:
        if s > pos:
            return False
        if pos < e:
            return True
    return False


def _find_if_exists_begin(text: str, pos: int = 0) -> _IfExistsMatch | None:
    """Find the next `IF [NOT] EXISTS (<select>) BEGIN <body> END` block — OR the block-less
    `IF [NOT] EXISTS (<select>) <single-statement>;` form (issue #3252 RC1) — at/after pos.
    Heads inside a string literal or comment are skipped (see _atom_masked_spans)."""
    masked = _atom_masked_spans(text)
    for head in _IF_EXISTS_HEAD.finditer(text, pos):
        if _pos_in_spans(head.start(), masked):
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


def _find_if_object_id_dcl(text: str, pos: int = 0) -> _IfObjectIdDclMatch | None:
    """Find the next `IF OBJECT_ID('schema.name', 'U'|'V'|'P') IS NOT NULL` block guarding
    pure GRANT/REVOKE statements at/after pos."""
    masked = _atom_masked_spans(text)
    for head in _IF_OBJECT_ID_HEAD.finditer(text, pos):
        if _pos_in_spans(head.start(), masked):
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


def _convert_default_expr(expr_raw: str, table: str, col: str) -> str:
    """Convert a T-SQL DEFAULT expression to PG. Unwraps SS's `((…))` wrapping, maps
    BIT 1/0 → TRUE/FALSE (via the file-level bit registry), and routes the rest through
    the AST (newsequentialid()→gen_random_uuid(), getutcdate()→now(), N'…'→'…')."""
    e = expr_raw.strip().rstrip(";").strip()
    while len(e) >= 2 and e[0] == "(" and e[-1] == ")" and _balanced_parens(e):
        e = e[1:-1].strip()
    if table and (table.lower(), col.lower()) in _BIT_COLS and e in ("0", "1"):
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
    toks = _IDENT_TOKEN.findall(m.group("tbl"))
    tname = (toks[-1].strip('[]"') if toks else "")
    expr = _convert_default_expr(m.group("expr"), tname, col)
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
        # Self-aliased UPDATE…FROM with an outer join: no semantics-preserving PG
        # rewrite exists (see `_update_alias_outer_join`) — report, don't emit.
        if isinstance(stmt, exp.Update) and _update_alias_outer_join(stmt):
            txt = stmt.sql(dialect="tsql")
            _record_unhandled_update(stmt, txt)
            unhandled.append({"kind": "UPDATE-OUTER-JOIN", "snippet": _gap_snippet(txt)})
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
                ac = _transpile_alter_column(stmt.sql(dialect="tsql"))
                if ac is not None:
                    out.append(ac)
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
      - literal schema name → double-quoted (`"` doubled) so PG preserves exact case
    Single quotes are doubled for safe embedding inside `'...'`."""
    macro = _macro_ident(raw_schema)
    ident = macro if macro is not None else '"' + raw_schema.replace('"', '""') + '"'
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


def mj_transpile(sql: str, *, pretty: bool = True, identify: bool = True) -> dict:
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

    # File-level pass: register every BIT column so boolean comparisons in separate
    # statements can be resolved (see `_rewrite_boolean_int_comparisons`). Augment with
    # boolean columns of tables declared OUTSIDE this file (the baseline / earlier
    # migrations), supplied as JSON [["table","col"],…] in MJ_EXTRA_BIT_COLS — needed to
    # coerce 1/0 → TRUE/FALSE in seed INSERTs that target core tables (e.g. User.IsActive).
    global _BIT_COLS, _UNHANDLED_UPDATE_TABLES
    _UNHANDLED_UPDATE_TABLES = set()
    _BIT_COLS = _collect_bit_columns(sql)
    # Registry transport: prefer a file path (MJ_EXTRA_BIT_COLS_FILE) so a large
    # registry never has to ride an env var (which caps at ~128 KB and fails the
    # spawn with E2BIG). Fall back to the inline MJ_EXTRA_BIT_COLS env for callers
    # (and tests) that still set it directly.
    extra = None
    extra_file = _os.environ.get("MJ_EXTRA_BIT_COLS_FILE")
    if extra_file:
        try:
            with open(extra_file, "r", encoding="utf-8") as _f:
                extra = _f.read()
        except Exception:  # noqa: BLE001
            extra = None
    if extra is None:
        extra = _os.environ.get("MJ_EXTRA_BIT_COLS")
    if extra:
        try:
            _BIT_COLS |= {(t.lower(), c.lower()) for t, c in _json.loads(extra)}
        except Exception:  # noqa: BLE001
            pass

    dropped: list[dict] = []
    for batch in _GO_SPLIT.split(sql):
        if not batch.strip():
            continue
        out_sql, u, d = _transpile_batch(batch, pretty)
        out.extend(out_sql)
        unhandled.extend(u)
        dropped.extend(d)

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
    # Walk the batch, alternating between recognized envelopes and plain SQL gaps.
    while pos < len(batch):
        ext = _next_match(cache, "ext", _SP_EXTPROP.search, batch, pos)
        dxp = _next_match(cache, "dxp", _SP_DROPEXTPROP.search, batch, pos)
        ife = _next_match(cache, "ife", _find_if_exists_begin, batch, pos)
        ifo = _next_match(cache, "ifo", _find_if_object_id_dcl, batch, pos)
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
    if "--collect-bitcols" in sys.argv:
        # Emit [["table","col"],…] for every BIT/BOOLEAN column in the piped SQL — lets the
        # convert driver build a cross-file registry (baseline tables) for INSERT coercion.
        print(json.dumps(sorted(list(_collect_bit_columns(sys.stdin.read())))))
    else:
        result = mj_transpile(sys.stdin.read())
        print(json.dumps(result, indent=2))
