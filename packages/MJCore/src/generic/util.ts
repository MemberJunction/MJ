import type { BaseEntity } from "./baseEntity";
import type { EntityInfo } from "./entityInfo";
import type { IEntityDataProvider, IMetadataProvider, IRunViewProvider } from "./interfaces";
import { LogError } from "./logging";
import { NormalizeUUID } from '@memberjunction/global';
import type { UserInfo } from "./securityInfo";
import {
    IsBooleanSQLType,
    IsBinarySQLType,
    IsCurrencySQLType,
    IsDateSQLType,
    IsFloatSQLType,
    IsIntegerSQLType,
    IsIntervalSQLType,
    IsJsonSQLType,
    IsNetworkSQLType,
    IsStringSQLType,
    IsUuidSQLType,
} from "@memberjunction/sql-dialect";

/**
 * Canonical lookup key for a primary-key value when rows from different sources (a probe's
 * `RecordPK` column, a loaded row, a `CompositeKey`) must be matched by value.
 *
 * UUID keys are case-insensitive by definition (SQL Server returns them upper-case, PostgreSQL
 * lower-case), so they are normalized with {@link NormalizeUUID}. Every other type keeps its
 * exact text after trimming: lower-casing a case-sensitive `nvarchar`/`text` key would merge
 * `'ABC'` and `'abc'` into one record.
 *
 * Both sides of a match must use this function with the same `isUuid` for the same field.
 */
export function CanonicalPrimaryKeyValue(value: string, isUuid: boolean): string {
    const text = value.trim();
    return isUuid ? NormalizeUUID(text) : text;
}

function instantiateEntityForHydration<T extends BaseEntity>(
    md: IMetadataProvider,
    entityName: string,
    contextUser?: UserInfo
): Promise<T> {
    if (md.GetEntityObjectWithOptions) {
        return md.GetEntityObjectWithOptions<T>(entityName, { SkipNewRecord: true }, contextUser);
    }
    return md.GetEntityObject<T>(entityName, contextUser);
}

/**
 * Whether a SQL type is the date-only `date` type: a calendar day with no time and no zone, as
 * opposed to any of the timestamp types, which name an instant. The distinction decides which
 * zone a value may be rendered in, and getting it wrong moves the day (see FormatDateOnly).
 * The same spelling covers SQL Server and PostgreSQL.
 */
export function IsDateOnlySQLType(sqlType: string | null | undefined): boolean {
    return (sqlType ?? '').trim().toLowerCase() === 'date';
}

/**
 * Formats a date-only value as the calendar day it stores, in the reader's locale format.
 *
 * A `date` column arrives as a Date at UTC midnight. Passing that through a local-time formatter
 * subtracts the reader's offset and lands on the previous day for everyone west of Greenwich: a
 * stored 2026-11-20 renders as 11/19/2026 in America/New_York, and 2026-01-01 as 12/31/2025, the
 * wrong year. Pinning the zone to UTC rather than switching to toISOString() keeps the reader's
 * locale format (a US reader still sees 11/20/2026, a UK reader 20/11/2026) and changes only the
 * zone the day is computed in. Any `options` the caller passes are honoured except the zone.
 *
 * @param value A Date, an epoch number, or a date string; an unparseable value is returned as-is
 * @param options Intl date options (month/day/year styles, dateStyle, weekday); timeZone is always UTC
 * @param locale Locale for the format; defaults to the runtime's locale
 */
export function FormatDateOnly(value: Date | string | number, options?: Intl.DateTimeFormatOptions, locale?: string | string[]): string {
    const date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) {
        return String(value);
    }
    return date.toLocaleDateString(locale, { ...options, timeZone: 'UTC' });
}

/**
 * Minimal structural shape consulted by `RunMaybeSerial`. Anything that exposes
 * a boolean `IsInTransaction` (e.g. a `DatabaseProviderBase` subclass) qualifies.
 * The check is purely structural and tolerates objects that don't expose the
 * flag (in which case the helper defaults to parallel execution).
 */
export interface TransactionAwareProvider {
    readonly IsInTransaction: boolean;
}

/**
 * Returns the TypeScript type that corresponds to the SQL type passed in.
 *
 * Classification is delegated to `@memberjunction/sql-dialect` so adding a new
 * dialect or column type is a one-stop change in the dialect class — never a
 * grep-and-edit through every util / codegen / sync site.
 */
export function TypeScriptTypeFromSQLType(sqlType: string): 'string' | 'number' | 'boolean' | 'Date' {
    if (IsStringSQLType(sqlType) || IsUuidSQLType(sqlType) || IsBinarySQLType(sqlType)) return 'string';
    if (IsDateSQLType(sqlType)) return 'Date';
    if (IsBooleanSQLType(sqlType)) return 'boolean';
    return 'number';
}

export function TypeScriptTypeFromSQLTypeWithNullableOption(sqlType: string, addNullableOption: boolean): 'string' | 'string | null' | 'number' | 'number | null' | 'boolean' | 'boolean | null' | 'Date' | 'Date | null' {
    const retVal = TypeScriptTypeFromSQLType(sqlType);
    if (addNullableOption) {
        return retVal + ' | null' as 'string | null' | 'number | null' | 'boolean | null' | 'Date | null';
    }
    else {
        return retVal;
    }
}


/**
 * Formats a value based on the parameters passed in
 * @param sqlType - Required - the base type in SQL Server, for example int, nvarchar, etc. For types that have a length like numeric(28,4) or nvarchar(50) do NOT provide the length, just numeric and nvarchar in those examples
 * @param value - Value to format
 * @param decimals Number of decimals to show, defaults to 2
 * @param currency Currency to use when formatting, defaults to USD
 * @param maxLength Maximum length of the string to return, if the formatted value is longer than this length then the string will be truncated and the trailingChars will be appended to the end of the string 
 * @param trailingChars Only used if maxLength is > 0 and the string being formatted is > maxLength, this is the string that will be appended to the end of the string to indicate that it was truncated, defaults to "..."
 * @returns either the original string value or a formatted version. If the format cannot be applied an an exception occurs it is captured and the error is put to the log, and the original value is returned
 */
export function FormatValue(sqlType: string, 
                            value: any, 
                            decimals: number = 2, 
                            currency: string = 'USD', 
                            maxLength: number = 0, 
                            trailingChars: string = "..."): string {
    try {
        const retVal = FormatValueInternal(sqlType, value, decimals, currency, maxLength, trailingChars);
        if (maxLength > 0 && retVal && retVal.length > maxLength)
            return retVal.substring(0, maxLength) + trailingChars;
        else
            return retVal;
    }
    catch (e) {
        LogError(`Error formatting value ${value} of type ${sqlType} with decimals ${decimals} and currency ${currency}`, e);
        return value; // just return the value as is if we cant format it
    }
}

// internal only function used by FormatValue() to do the actual formatting
function FormatValueInternal(sqlType: string,
                             value: any,
                             decimals: number = 2,
                             currency: string = 'USD',
                             // eslint-disable-next-line @typescript-eslint/no-unused-vars
                             maxLength: number = 0,
                             // eslint-disable-next-line @typescript-eslint/no-unused-vars
                             trailingChars: string = "...") {
    if (value === null || value === undefined) {
        return value;
    }

    // Special-case the synthetic 'percent' type — not a real SQL type, just a
    // formatting hint callers pass in via FormatValue().
    if (sqlType.trim().toLowerCase() === 'percent') {
        return new Intl.NumberFormat(undefined, {
            style: 'percent',
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals,
        }).format(value);
    }

    if (IsCurrencySQLType(sqlType)) {
        if (isNaN(value)) return value;
        return new Intl.NumberFormat(undefined, {
            style: 'currency',
            currency,
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals,
        }).format(value);
    }

    if (IsDateOnlySQLType(sqlType)) {
        return FormatDateOnly(value);
    }

    if (IsDateSQLType(sqlType) || IsIntervalSQLType(sqlType)) {
        return new Intl.DateTimeFormat().format(new Date(value));
    }

    if (IsFloatSQLType(sqlType)) {
        return new Intl.NumberFormat(undefined, {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals,
        }).format(value);
    }

    if (IsIntegerSQLType(sqlType)) {
        return new Intl.NumberFormat(undefined, {
            minimumFractionDigits: 0,
            maximumFractionDigits: 0,
        }).format(value);
    }

    if (IsBooleanSQLType(sqlType)) {
        return value ? 'true' : 'false';
    }

    if (IsUuidSQLType(sqlType) || IsStringSQLType(sqlType) || IsJsonSQLType(sqlType)
        || IsBinarySQLType(sqlType) || IsNetworkSQLType(sqlType)) {
        return String(value);
    }

    return value;
}


/**
 * Returns a string that contains the full SQL type including length, precision and scale if applicable
 * @param baseType 
 * @param length 
 * @param precision 
 * @param scale 
 * @returns 
 */
export function SQLFullType(baseType: string, length: number, precision: number, scale: number): string {
    const type = baseType.trim().toLowerCase();
    let sOutput: string = type;
    if (type === 'varchar' )
        sOutput += `(${length > 0 ? length : 'MAX'})`;
    else if (type === 'nvarchar')
        sOutput += `(${length > 0 ? length / 2 : 'MAX'})`; // nvarchar divide the system length by 2 to get the actual length for the output
    else if (type === 'char')
        sOutput += `(${length})`;
    else if (type === 'varbinary')
        // A bare `varbinary` parameter or variable means varbinary(1) in T-SQL, which silently
        // truncates every value to one byte — so always emit the length, MAX when unbounded (-1).
        sOutput += `(${length > 0 ? length : 'MAX'})`;
    else if (type === 'binary')
        sOutput += `(${length > 0 ? length : 1})`;
    else if (type === 'nchar')
        sOutput += `(${length / 2})`; // nchar divide the system length by 2 to get the actual length for the output
    else if (type === 'decimal' || type === 'numeric')
        sOutput += `(${precision}, ${scale})`;
    else if (type === 'float')
        sOutput += `(${precision})`;
    // PostgreSQL types that don't take length/precision parameters — return as-is:
    // text, boolean, uuid, json, jsonb, bytea, timestamptz, timestamp, inet, cidr, interval, serial, bigserial

    return sOutput;
}

/**
 * This function determines the actual maximum length for a given SQL field based on the base type and the length specified in the schema. 
 * For example, for a varchar(50) field, the length is 50, for an nvarchar(50) field, the length is 50/2 = 25
 * @param sqlBaseType 
 * @param sqlLength 
 * @returns 
 */
export function SQLMaxLength(sqlBaseType: string, sqlLength: number): number {
    switch (sqlBaseType.trim().toLowerCase()) {
        case 'varchar':
        case 'char':
            return sqlLength > 0 ? sqlLength : 0; // -1 or 0 means MAX/unlimited
        case 'text': // SQL Server text (2GB) or PostgreSQL text (unlimited)
            return sqlLength > 0 ? sqlLength : 0; // PostgreSQL text has no explicit length — 0 means unlimited
        case 'nvarchar':
        case 'nchar':
        case 'ntext':
            return sqlLength > 0 ? sqlLength / 2 : 0; // length in the schema is the # of bytes and on unicode fields we divide by 2 to get the # of characters a user is allowed to put in.
        case 'uniqueidentifier': // SQL Server UUID type
        case 'uuid': // PostgreSQL UUID type
            return 36; // UUID string representation: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
        default:
            return 0;
    }
}

/**
 * Byte cap of a binary column, or 0 when it has none. `varbinary(MAX)` reports -1 and PostgreSQL
 * `bytea` reports no length. SQL Server `image` reports 16 in `sys.columns.max_length`, which is the
 * size of its text pointer rather than a limit, so it is unbounded here too.
 */
export function SQLMaxByteLength(sqlBaseType: string, sqlLength: number): number {
    switch (sqlBaseType.trim().toLowerCase()) {
        case 'binary':
        case 'varbinary':
            return sqlLength > 0 ? sqlLength : 0; // -1 means MAX
        default:
            return 0; // image, bytea and anything else: no byte cap
    }
}

const _stopwords = [
    "a", "about", "above", "after", "again", "against", "ain", "all", "am", "an", "and", "any", "are", "aren", "aren't", "as", "at",
    "be", "because", "been", "before", "being", "below", "between", "both", "but", "by",
    "can", "couldn", "couldn't", "could",
    "d", "did", "didn", "didn't", "do", "does", "doesn", "doesn't", "doing", "don", "don't", "down", "during",
    "each",
    "few", "for", "from", "further",
    "had", "hadn", "hadn't", "has", "hasn", "hasn't", "have", "haven", "haven't", "having", "he", "her", "here", "hers", "herself", "him", "himself", "his", "how",
    "i", "if", "in", "into", "is", "isn", "isn't", "it", "it's", "its", "itself",
    "just",
    "ll",
    "m", "ma", "me", "mightn", "mightn't", "more", "most", "mustn", "mustn't", "my", "myself",
    "needn", "needn't", "no", "nor", "not", "now",
    "o", "of", "off", "on", "once", "only", "or", "other", "our", "ours", "ourselves", "out", "over", "own",
    "re",
    "s", "same", "shan", "shan't", "she", "she's", "should", "should've", "shouldn", "shouldn't", "so", "some", "such",
    "t", "than", "that", "that'll", "the", "their", "theirs", "them", "themselves", "then", "there", "these", "they", "this", "those", "through", "to", "too",
    "under", "until", "up",
    "ve", "very",
    "was", "wasn", "wasn't", "we", "were", "weren", "weren't", "what", "when", "where", "which", "while", "who", "whom", "why", "will", "with", "won", "won't", "wouldn", "wouldn't",
    "y", "you", "you'd", "you'll", "you're", "you've", "your", "yours", "yourself", "yourselves"
];

/**
 * This function returns an array of common stop words that are used in text processing
 * @returns An array of common stop words that are used in text processing
 */
export function CommonStopWords(): string[] {
    return _stopwords;
}

/**
 * This function takes a string and removes common stop words from it, using the CommonStopWords() function to get the list of stop words
 * @param inputString 
 * @returns 
 */
export function StripStopWords(inputString: string): string {
    const stopwordPattern = new RegExp(`\\b(${_stopwords.join('|')})\\b`, 'gi');
    let outputString = inputString.replace(stopwordPattern, '');
    outputString = outputString.replace(/ +/g, ' ');  // Replace multiple spaces with a single space
    return outputString;
}


/**
 * Returns a system-wide standard CodeName which is a programmatically acceptable identifier for a class, variable, etc using a standard replacement strategy for characters that are not acceptable in that context from a regular name
 */
export function CodeNameFromString(input: string): string {
    // the code below replaces characters invalid for SQL or TypeScript identifiers with _ and stashes the result in a private variable so we only do this once
    // Replace all invalid characters with _
    let codeName = input.replace(/[^a-zA-Z0-9_]/g, "_");

    // Prepend an underscore if the first character is a number
    if (/^[0-9]/.test(codeName)) {
        codeName = "_" + codeName;
    }
    return codeName;
}

/**
 * Run concurrent promises with a maximum concurrency level
 * @param concurrency - The number of concurrently running promises
 * @param funcs - An array of functions that return promises
 * @returns A promise that resolves to an array of the resolved values from the promises returned by funcs
 */
export function Concurrent<V>(concurrency: number, funcs: (() => Promise<V>)[]): Promise<V[]> {
  return new Promise((resolve, reject) => {
    let index = -1;
    const p: Promise<V>[] = [];
    for (let i = 0; i < Math.max(1, Math.min(concurrency, funcs.length)); i++) runPromise();
    function runPromise() {
      if (++index < funcs.length) (p[p.length] = funcs[index]()).then(runPromise).catch(reject);
      else if (index === funcs.length) Promise.all(p).then(resolve).catch(reject);
    }
  });
}

/**
 * Runs a list of save/work factories with transaction-aware concurrency:
 *   - If `provider.IsInTransaction` is `true`, runs them sequentially via
 *     `await` (no microtask interleaving, no contention on the single
 *     transaction-bound connection).
 *   - Otherwise, fans them out concurrently via `Promise.all`.
 *
 * Use this anywhere you would normally write `Promise.all(items.map(save))`
 * but a single shared transaction is in flight. The PostgreSQL provider
 * holds its active transaction on a single `pg.PoolClient`, so concurrent
 * `Save()` calls would queue up on that one client anyway — and worse,
 * combined with non-DB async work (e.g. embedding compute), the queue can
 * deadlock. Sequential execution avoids that entirely.
 *
 * SQL Server preserves the original parallelism: `IsInTransaction` is
 * `false` by default on `DatabaseProviderBase`, and the SQL Server provider
 * doesn't override it.
 *
 * Pass factory functions (`() => Promise<T>`) rather than already-started
 * promises so saves only start when we're ready to await them.
 *
 * @param provider — the active data provider (used to read transaction state)
 * @param factories — work units to run; each is invoked when its turn comes
 * @returns the results in input order
 */
export async function RunMaybeSerial<T>(
    provider: unknown,
    factories: (() => Promise<T>)[]
): Promise<T[]> {
    if (factories.length === 0) return [];
    const inTx = !!(provider as TransactionAwareProvider | null | undefined)?.IsInTransaction;
    if (inTx) {
        const results: T[] = [];
        for (const fn of factories) {
            results.push(await fn());
        }
        return results;
    }
    return Promise.all(factories.map(fn => fn()));
}

/**
 * Runs an array of promise-returning task factories with a bounded number of
 * tasks in flight at once, preserving input order in the returned array.
 *
 * Unlike `Promise.all(items.map(...))`, which launches every task immediately
 * and can exhaust connection pools on large batches, `RunWithConcurrency` runs
 * at most `maxConcurrency` tasks simultaneously. If any task rejects, no
 * further queued tasks are started and the returned promise rejects with the
 * first error after in-flight tasks settle.
 *
 * @param tasks - Factory functions that start each unit of work when invoked
 * @param maxConcurrency - Maximum number of concurrent in-flight tasks (clamped to >= 1; `Infinity` runs all tasks concurrently; non-positive or `NaN` values clamp to 1)
 * @returns Results in the same index order as `tasks`
 */
export async function RunWithConcurrency<T>(
    tasks: ReadonlyArray<() => Promise<T>>,
    maxConcurrency: number
): Promise<T[]> {
    if (tasks.length === 0) {
        return [];
    }
    const limit = maxConcurrency === Infinity
        ? tasks.length
        : (Number.isFinite(maxConcurrency) && maxConcurrency >= 1
            ? Math.min(Math.floor(maxConcurrency), tasks.length)
            : 1);
    const results = new Array<T>(tasks.length);
    let nextIndex = 0;
    let firstError: unknown = undefined;
    let failed = false;

    async function worker(): Promise<void> {
        while (!failed) {
            const currentIndex = nextIndex++;
            if (currentIndex >= tasks.length) {
                return;
            }
            try {
                results[currentIndex] = await tasks[currentIndex]();
            } catch (err) {
                if (!failed) {
                    failed = true;
                    firstError = err;
                }
                return;
            }
        }
    }

    const workers: Promise<void>[] = [];
    for (let i = 0; i < limit; i++) {
        workers.push(worker());
    }
    await Promise.all(workers);

    if (failed) {
        throw firstError;
    }
    return results;
}

/**
 * The DBMS may store the default value for a column with extra parens, for example ((1)) or (getdate()) or (('Pending')) or (('Active')) and in addition for unicode characters
 * it may prefix the value with an N, for example N'Active'. This function will strip out the extra parens and the N prefix if it exists and return the actual default value
 * @param storedDefaultValue - The default value as stored in the DBMS 
 */
export function ExtractActualDefaultValue(storedDefaultValue: string): string {
    if (!storedDefaultValue || storedDefaultValue.trim().length === 0)
        return storedDefaultValue;

    const noParens = StripContainingParens(storedDefaultValue);
    const unicodeStripped = StripUnicodePrefix(noParens);

    // now, we need to see if the unicodeStripped value is exactly equal to NULL which should be treated 
    // as the same as no default value. Without checking this, string data types that have a DEFAULT set to NULL
    // which is the same as no default, will end up with a STRING 'null' in the default value, but that isn't the
    // intent. 
    // BY CHECKING this BEFORE we strip the single quotes, we allow for a string of 'NULL', 'null' etc to exist
    // in a string data type's default value. As odd as that might be for a string default value it should be allowed
    if (unicodeStripped.trim().toLowerCase() === 'null') {
        return null;  // return the actual TypeScript/JavaScript null here as opposed to a string
    }
    else {
        // our unicodeStripped value is NOT equal to exact match of null, so whatever we have is what we use
        // but we strip single quotes now
        const finalValue = StripSingleQuotes(unicodeStripped);

        return finalValue;    
    }
}


/**
 * Strips out the N prefix and single quotes from a string if they exist so that a value like
 * N'Active' becomes Active
 */
export function StripUnicodePrefix(value: string): string {
    if (!value){
        return value;
    }

    value = value.trim(); // trim it first

    // check to see if the first character is an N and if the character after
    // that as well as the last character are single quotes, if so, strip all of those out
    if (value && value.toUpperCase().startsWith('N') &&
        value.length > 1 && value.charAt(1) === '\'' && 
        value.charAt(value.length - 1) === '\'') {
        return value.substring(2, value.length - 1); // strip out the N and the single quotes for example N'Active' becomes Active
    }

    return value;
}

/**
 * Strips out single quotes from a string if they exist so that a value like
 * 'Active' becomes Active
 * @param value 
 * @returns 
 */
export function StripSingleQuotes(value: string): string {
    if (!value) return value;

    const val = value.trim(); // trim it first

    // now check for symmetrical single quotes and remove them
    // this is for cases like 'Pending' or 'Active' which are stored in the DB as ('Pending') or ('Active')
    return val.startsWith("'") && val.endsWith("'") ? val.substring(1, val.length - 1) : val;
}


/**
 * Strips out any number of symmetric containing parens from a string, for example ((0)) becomes 0
 * and ('Active') becomes 'Active'
 * @param value 
 * @returns 
 */
export function StripContainingParens(value: string): string {
    if (value.startsWith('(') && value.endsWith(')')) {
        // recursive call so if we have ((0)) we keep stripping parens until we get to inner value
        // could be something like (getdate()) in which case we'll only strip the SYMMENTRIC parens
        return StripContainingParens(value.substring(1, value.length - 1));
    }
    return value;
}



/**
 * Converts an array of plain JavaScript objects into fully-hydrated `BaseEntity`
 * subclass instances, using `Promise.all` for parallel creation.
 *
 * This is the canonical way to batch-convert raw data (e.g. from a custom stored
 * procedure, RunQuery result, or any non-RunView data source) into typed entity
 * objects that support `.Save()`, `.Load()`, dirty-tracking, and all other
 * `BaseEntity` capabilities.
 *
 * Items that are already `BaseEntity` instances (detected via `instanceof` or
 * duck-typing the `.Save()` method) are returned as-is, making this function
 * safe to call on mixed arrays.
 *
 * **Performance note:** All entity creations run in parallel via `Promise.all`.
 * For large arrays (500+ items), consider chunking to avoid memory pressure.
 *
 * @param md - The metadata provider used to create entity instances. On the client
 *   side this is typically `new Metadata()`; on the server side it is the active
 *   `IMetadataProvider` (e.g. `Metadata.Provider`).
 * @param entityName - The MemberJunction entity name, e.g. `'MJ: Conversation Details'`.
 *   Must match a registered entity exactly (case-insensitive, trimmed).
 * @param items - Plain objects whose keys map to entity field names. Each object is
 *   passed to `entity.LoadFromData()` which populates the entity without marking
 *   fields as dirty (i.e. the entity starts in a "clean" / not-new state).
 * @param contextUser - Optional user context for server-side operations. Required on
 *   the server where multiple users are served concurrently; can be omitted on the
 *   client where user context is already established.
 * @returns A parallel-resolved array of typed entity objects in the same order as
 *   the input `items` array.
 *
 * @example
 * ```typescript
 * import { Metadata, TransformSimpleObjectToEntityObject } from '@memberjunction/core';
 *
 * const md = new Metadata();
 * const rawRows = queryResult.Results as SomeRawType[];
 * const entities = await TransformSimpleObjectToEntityObject<MyEntity>(
 *   md, 'My Entity Name', rawRows, contextUser
 * );
 * // entities is MyEntity[] — fully usable with .Save(), .Load(), etc.
 * ```
 */
export async function TransformSimpleObjectToEntityObject<T extends BaseEntity>(
    md: IMetadataProvider,
    entityName: string,
    items: Array<Record<string, unknown>>,
    contextUser?: UserInfo,
    batchUnfilteredCache?: ReadonlyMap<string, ReadonlyArray<BaseEntity | Record<string, unknown>>>
): Promise<Array<T>> {
    if (items.length === 0) return [];

    // Look up EntityInfo once via the O(1) name map. Inside GetEntityObject this
    // would be called per row via a 314-entity linear scan — prohibitive in hot
    // paths like cache restoration. Defensive `?.` for test mocks that don't
    // implement EntityByName — those fall through to the slow path below.
    const entityInfo = md.EntityByName?.(entityName);

    // IS-A inheritance requires real async work (parent/child entity discovery via
    // DB round-trips). For non-IS-A entities — the vast majority — every async
    // hop in GetEntityObject + LoadFromData resolves synchronously, so the awaits
    // are pure Zone.js / microtask overhead. Take a sync fast path in that case.
    const isISA = !!(entityInfo?.IsParentType || entityInfo?.IsChildType);

    if (entityInfo && !isISA) {
        const provider = md as unknown as IEntityDataProvider;
        const results: T[] = new Array(items.length);
        let prototype: T | null = null;
        // Captured from the prototype instance so we don't have to import BaseEntity
        // (would create a circular dependency through entityInfo.ts).
        let SubClassCtor: (new (entity: EntityInfo, provider: IEntityDataProvider | null) => T) | null = null;

        for (let i = 0; i < items.length; i++) {
            const item = items[i];

            // Per-row duck-type check — supports mixed batches where some items
            // are already BaseEntity instances (e.g. from RunView entity_object
            // results being re-wrapped by a downstream pipeline).
            if (typeof (item as { Save?: unknown }).Save === 'function') {
                results[i] = item as unknown as T;
                continue;
            }

            // Pay GetEntityObject's full setup cost once for the first plain row.
            // Subsequent rows are constructed synchronously via the prototype's
            // own constructor, skipping the per-row Config / InitializeParentEntity
            // awaits (both no-ops for non-IS-A entities).
            if (!prototype) {
                prototype = await instantiateEntityForHydration<T>(md, entityName, contextUser);
                if (!prototype) {
                    // GetEntityObject returned null (its outer catch swallows instantiation
                    // failures to null). Fail with a clear, actionable message rather than
                    // dereferencing `.constructor` on null.
                    throw new Error(`TransformSimpleObjectToEntityObject: could not instantiate an entity object for '${entityName}' — GetEntityObject returned null. The entity's registered class likely failed to construct in this context (e.g. a server-only subclass in a client process); ensure the correct client/server entity subclasses are loaded.`);
                }
                SubClassCtor = prototype.constructor as new (entity: EntityInfo, provider: IEntityDataProvider | null) => T;
                prototype.LoadFromData(item);
                results[i] = prototype;
                continue;
            }

            const e = new SubClassCtor!(entityInfo, provider);
            if (provider && typeof (e as unknown as { BindProvider?: (p: IEntityDataProvider) => void }).BindProvider === 'function' && (e as unknown as { BoundProvider?: IEntityDataProvider | null }).BoundProvider !== provider) {
                (e as unknown as { BindProvider: (p: IEntityDataProvider) => void }).BindProvider(provider);
            }
            if (contextUser) {
                (e as unknown as { ContextCurrentUser?: UserInfo }).ContextCurrentUser = contextUser;
            }
            // LoadFromData is effectively sync for non-parent-type entities —
            // its only await is InitializeChildEntity which early-returns when
            // !IsParentType. SetMany still runs synchronously inline, so calling
            // without await skips one microtask hop per row.
            e.LoadFromData(item);
            results[i] = e;
        }
        return results;
    }

    // Batched IS-A parent hydration: when the provider implements batched `RunViews`
    // (DatabaseProviderBase / GraphQLDataProvider), hydrate all N parent records and
    // resolve/load their child hierarchy level-by-level in O(depth) queries instead of O(2N).
    // Minimal test providers without `RunViews` (e.g. LoadHintTestProvider) fall through
    // to the per-row path below.
    if (
        entityInfo?.IsParentType &&
        items.length > 0 &&
        typeof (md as Partial<IRunViewProvider>).RunViews === 'function'
    ) {
        type PlainRow = Record<string, string | number | boolean | Date | object | null | undefined>;
        const results: T[] = new Array(items.length);
        const pendingPeers: Array<{ entity: BaseEntity; data: PlainRow }> = [];

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (typeof (item as { Save?: () => Promise<boolean> }).Save === 'function') {
                results[i] = item as T;
                continue;
            }
            const entity = await instantiateEntityForHydration<T>(md, entityName, contextUser);
            if (!entity) {
                throw new Error(`TransformSimpleObjectToEntityObject: could not instantiate an entity object for '${entityName}' — GetEntityObject returned null.`);
            }
            results[i] = entity;
            pendingPeers.push({ entity, data: item as PlainRow });
        }

        if (pendingPeers.length > 0) {
            const coordinator = pendingPeers[0].entity;
            if (typeof coordinator.LoadFromDataBatchAsISAParent === 'function') {
                await coordinator.LoadFromDataBatchAsISAParent(pendingPeers, md, contextUser, batchUnfilteredCache);
            } else {
                await Promise.all(pendingPeers.map(p => p.entity.LoadFromData(p.data)));
            }
        }
        return results;
    }

    // Slow / correct path: IS-A child entities, minimal providers without RunViews, and
    // mocks that don't implement EntityByName. Per-row async — preserves original semantics.
    const entityPromises = items.map(async (item) => {
        if (typeof (item as { Save?: unknown }).Save === 'function') {
            return item as unknown as T;
        }
        const entity = await instantiateEntityForHydration<T>(md, entityName, contextUser);
        await entity.LoadFromData(item);
        return entity;
    });
    return await Promise.all(entityPromises);
}