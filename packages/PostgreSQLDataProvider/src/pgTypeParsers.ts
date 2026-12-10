import pg from 'pg';

/**
 * PostgreSQL wire-protocol OIDs for the two numeric types whose values
 * node-postgres returns as strings by default.
 */
export const PG_INT8_OID = 20;
export const PG_NUMERIC_OID = 1700;
/** PostgreSQL wire-protocol OID for the date-only DATE type. */
export const PG_DATE_OID = 1082;

/**
 * The DATE text parser that was registered when this module loaded: node-postgres'
 * built-in one, unless the host registered its own before importing this package.
 * {@link ParseDateOnly} falls back to this snapshot, not to a lookup at call time, so a
 * host that registers ParseDateOnly globally via `pg.types.setTypeParser` does not make
 * it call itself for `infinity`, BC dates, or unparseable text. Undefined only when
 * `pg.types` is absent, which happens in unit tests that mock `pg`; ParseDateOnly then
 * returns null for those inputs.
 */
const defaultDateParser: ((v: string) => Date | number | null) | undefined =
    typeof pg?.types?.getTypeParser === 'function'
        ? (pg.types.getTypeParser(PG_DATE_OID as never, 'text' as never) as (v: string) => Date | number | null)
        : undefined;

/**
 * Parses a BIGINT (int8) text value to a JS number. Values outside the IEEE-754
 * safe-integer range are returned as the original string rather than silently
 * losing precision.
 */
export function ParseInt8(value: string): number | string {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : value;
}

/** @deprecated Use {@link ParseInt8}. */
export function parseInt8(value: string): number | string {
    return ParseInt8(value);
}

/**
 * Parses a NUMERIC/DECIMAL text value to a JS number. Mirrors the SQL Server
 * provider, whose driver (tedious) parses decimal columns into JS numbers.
 */
export function ParseNumeric(value: string): number {
    return parseFloat(value);
}

/** @deprecated Use {@link ParseNumeric}. */
export function parseNumeric(value: string): number {
    return ParseNumeric(value);
}

/**
 * Parses a DATE text value (`YYYY-MM-DD`) to a JS Date at UTC midnight.
 *
 * A SQL `date` column is a calendar day with no time and no zone. node-postgres'
 * default parser builds it at LOCAL midnight on the API server, so the instant it
 * hands the framework depends on where the server runs: a stored 2026-11-20
 * becomes 2026-11-19T23:00Z on a server in Berlin, and every display path that
 * reads the UTC parts of the value (the form field, the grid, the cards) then
 * shows the 19th. The SQL Server driver (tedious) returns UTC midnight, and the
 * framework's date-only rendering is built on that shape; this parser gives the
 * PostgreSQL provider the same contract. `infinity`, `-infinity`, BC dates and
 * anything else that is not a plain `YYYY-MM-DD` fall through to the DATE parser
 * that was registered when this module loaded (normally the pg default).
 *
 * The write side needs no counterpart, but it does depend on one thing staying
 * true: the provider serializes a Date as its ISO string and CodeGen casts a DATE
 * column straight from text — `(p_data->>'Field')::DATE` — and text-to-date
 * ignores the time and the zone, so 2026-11-20T00:00:00.000Z lands as the 20th
 * under any session TimeZone. Casting through TIMESTAMPTZ first would apply the
 * session zone and write the 19th where that zone is behind UTC.
 *
 * HOST CODE THAT RUNS ITS OWN pg QUERIES: when you write one of these values back,
 * pass `value.toISOString()`, not the Date itself. node-postgres serializes a Date
 * parameter in the server's local time (unless `pg.defaults.parseInputDatesAsUTC` is
 * set), so a UTC-midnight Date sent as-is from a server behind UTC goes out as the
 * evening before (2026-11-19T19:00:00.000-05:00 in New York) and is stored as the
 * 19th. Read the day with the UTC getters (`getUTCDate()`, not `getDate()`): the local
 * getters shift it the same way. The provider's entity saves, `ExecuteSQL` and
 * transaction groups already send the ISO string; `RunColocatedSQL` passes its
 * parameters to pg unchanged. The ISO string works for years 0001 to 9999: outside
 * that range JavaScript writes a signed, expanded year (`+010000-01-01T...`), which
 * PostgreSQL rejects, here and in the provider's own writes.
 */
export function ParseDateOnly(value: string): Date | number | null {
    const parts = value.split('-');
    if (parts.length === 3 && parts.every(p => p.length > 0 && /^\d+$/.test(p)) && parts[0].length >= 4) {
        const date = new Date(0);
        date.setUTCFullYear(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
        date.setUTCHours(0, 0, 0, 0);
        return date;
    }
    return defaultDateParser ? defaultDateParser(value) : null;
}

/**
 * Type-parser configuration for every pg Pool the provider creates (pass as
 * `types` in pg.PoolConfig). node-postgres leaves NUMERIC/DECIMAL and BIGINT
 * text values as strings to avoid precision loss, but MemberJunction entity
 * metadata types those columns as `number` and all consumers (RunView results,
 * GraphQL serialization, Explorer UI) assume JS numbers — the contract the SQL
 * Server provider already delivers. Without this, UI code that does
 * `cost.toFixed(4)` throws and token totals string-concatenate instead of sum.
 * DATE values are parsed to UTC midnight for the same reason: the SQL Server
 * driver delivers that shape and the framework's calendar-day rendering reads
 * the UTC parts (see ParseDateOnly). Timestamps are instants and keep the pg
 * defaults. All other OIDs, and all binary-format values, use the pg defaults.
 */
export const MJPostgresTypes: pg.CustomTypesConfig = {
    getTypeParser: ((oid: number, format?: 'text' | 'binary') => {
        if (format !== 'binary') {
            if (oid === PG_INT8_OID) {
                return ParseInt8;
            }
            if (oid === PG_NUMERIC_OID) {
                return ParseNumeric;
            }
            if (oid === PG_DATE_OID) {
                return ParseDateOnly;
            }
        }
        return pg.types.getTypeParser(oid as never, format as never);
    }) as pg.CustomTypesConfig['getTypeParser'],
};
