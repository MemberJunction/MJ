/**
 * Keeps the executed SQL out of the save- and delete-failure messages callers see.
 *
 * A provider appends the statement it ran, and its parameters, to the error it throws. That text
 * belongs in the server log, not in `LatestResult.Message` or a GraphQL error.
 */

/**
 * The save- or delete-failure message a caller may see: the database's own message, without the
 * executed SQL (see {@link StripExecutedSQL}) or the provider's "Error executing SQL" wrapper
 * (see {@link UnwrapSQLExecutionError}). The full message still belongs in the server log;
 * callers of this function log it themselves.
 */
export function SaveErrorMessageForUser(message: string): string {
    return UnwrapSQLExecutionError(StripExecutedSQL(message));
}

/** The lead-in a provider puts before the database's own message when a statement fails. */
const SQL_EXECUTION_ERROR_LEAD_IN = 'Error executing SQL';
/** The label the database's own message carries inside that wrapper. */
const SQL_EXECUTION_ERROR_LABEL = 'Error: ';

/**
 * Removes the provider's `Error executing SQL` / `Error: ` wrapper around a database error, so
 * `"Error executing SQL\n    Error: Violation of …"` reads `"Violation of …"`. Text before the
 * wrapper (such as a transaction group's "Transaction rolled back due to operation failure: ")
 * and after the database's message is kept. A message without the wrapper comes back unchanged.
 */
export function UnwrapSQLExecutionError(message: string): string {
    if (!message) {
        return message;
    }
    const leadAt = message.indexOf(SQL_EXECUTION_ERROR_LEAD_IN);
    if (leadAt < 0) {
        return message;
    }
    let at = leadAt + SQL_EXECUTION_ERROR_LEAD_IN.length;
    while (at < message.length && /\s/.test(message[at])) {
        at++;
    }
    if (!message.startsWith(SQL_EXECUTION_ERROR_LABEL, at)) {
        return message;
    }
    return message.slice(0, leadAt) + message.slice(at + SQL_EXECUTION_ERROR_LABEL.length);
}

/**
 * Drops the SQL text a provider appends to an execution error (`Query: …` and `Parameters: …`
 * lines and everything after them). A save's SQL can carry stored values the caller may not
 * read, such as the full-record JSON written to the audit trail.
 */
export function StripExecutedSQL(message: string): string {
    if (!message) {
        return message;
    }
    let cut = message.length;
    const match = /^[ \t]*(?:Query|Parameters):/m.exec(message);
    if (match) {
        cut = match.index;
    }
    // The provider's own "no rows" save errors put the SQL inline after a fixed lead-in.
    for (const leadIn of INLINE_SQL_LEAD_INS) {
        const at = message.indexOf(leadIn);
        if (at >= 0 && at + leadIn.length < cut) {
            cut = at + leadIn.length;
        }
    }
    return cut < message.length ? message.slice(0, cut).trimEnd() : message;
}

/**
 * True when the message carries SQL a provider appended to a failed statement: the
 * `Error executing SQL` wrapper (with its `Query:` / `Parameters:` lines) or a save error's inline
 * SQL. Lets a general-purpose error filter strip only messages that are known to carry SQL, so
 * unrelated text that happens to have a line starting with `Query:` is left alone.
 */
export function ContainsExecutedSQL(message: string): boolean {
    if (!message) {
        return false;
    }
    return message.includes(SQL_EXECUTION_ERROR_LEAD_IN) || INLINE_SQL_LEAD_INS.some((leadIn) => message.includes(leadIn));
}

/** Lead-ins after which a provider save error carries the executed SQL on the same line. */
const INLINE_SQL_LEAD_INS: readonly string[] = [
    'no rows returned from SQL:',
    'no MATCHING rows found within the database:',
];
