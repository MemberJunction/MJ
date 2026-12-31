import type { DatabasePlatform } from '@memberjunction/sql-dialect';

/** Names in the shared function lists that PostgreSQL lacks, so there they can only be user functions. */
const NOT_IN_POSTGRESQL: ReadonlySet<string> = new Set([
    'ISNULL', 'LEN', 'IIF', 'CHARINDEX', 'DATEPART', 'DATEDIFF', 'DATEADD', 'EOMONTH', 'GETDATE', 'GETUTCDATE', 'SYSDATETIME',
    'YEAR', 'MONTH', 'DAY', 'STDEV', 'STDEVP', 'VAR', 'VARP', 'COUNT_BIG', 'CHECKSUM_AGG',
]);

/** What a declared expression has to know about a platform. A new platform must answer every question. */
export interface PlatformFacts {
    /** Written before a string literal, so it keeps characters outside the database's code page. */
    NationalLiteralPrefix: string;
    /** Whether TRUE and FALSE are values. */
    HasBooleanLiterals: boolean;
    /** Whether DATEPART and its kind take a date part keyword as their first argument. */
    TakesDatePartKeyword: boolean;
    /** Functions the shared lists name that this platform does not have. */
    MissingFunctions: ReadonlySet<string>;
    /** How a row cap is written when the expression is translated to this platform. */
    RowCap: 'top' | 'limit';
    /** The type names a portable CAST is written with; `null` where the cast does not translate. */
    CastNames: { Integer: string; Varchar: string; MaxVarchar: { Name: string; Sizes: string[] } | null; Text: { Name: string; Sizes: string[] } | null };
}

export const PLATFORM_FACTS: Readonly<Record<DatabasePlatform, PlatformFacts>> = {
    sqlserver: {
        NationalLiteralPrefix: 'N',
        HasBooleanLiterals: false,
        TakesDatePartKeyword: true,
        MissingFunctions: new Set(),
        RowCap: 'top',
        CastNames: { Integer: 'INT', Varchar: 'NVARCHAR', MaxVarchar: null, Text: { Name: 'NVARCHAR', Sizes: ['MAX'] } },
    },
    postgresql: {
        NationalLiteralPrefix: '',
        HasBooleanLiterals: true,
        TakesDatePartKeyword: false,
        MissingFunctions: NOT_IN_POSTGRESQL,
        RowCap: 'limit',
        CastNames: { Integer: 'INTEGER', Varchar: 'VARCHAR', MaxVarchar: { Name: 'TEXT', Sizes: [] }, Text: null },
    },
};
