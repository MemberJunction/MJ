import { Arg, Ctx, Field, InputType, ObjectType, Query } from 'type-graphql';
import { SQLExpressionValidator } from '@memberjunction/global';
import { AppContext } from '../types.js';
import { LogError, LogStatus, LogStatusEx, Metadata } from '@memberjunction/core';
import { QueryCompositionEngine } from '@memberjunction/generic-database-provider';
import { RequireSystemUser } from '../directives/RequireSystemUser.js';
import { NoLog } from '../logging/NoLog.js';
import { v4 as uuidv4 } from 'uuid';
import { createHash, timingSafeEqual } from 'node:crypto';
import { GetReadOnlyDataSource, GetReadOnlyProvider } from '../util.js';
import { GetDbType } from '../index.js';
import { GetSystemUser } from '../auth/index.js';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
 
@InputType()
export class GetDataInputType {
    @Field(() => String)
    @NoLog
    Token: string;

    @Field(() => [String])
    Queries: string[];
}
  
  
@ObjectType()
export class GetDataOutputType {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => [String])
    Queries: string[];

    @Field(() => [String], { nullable: 'itemsAndList' }) // Allow nulls inside array & entire field nullable
    ErrorMessages: (string | null)[];

    /**
     * Each query's results will be converted to JSON and returned as a string
     */
    @Field(() => [String], { nullable: 'itemsAndList' }) // Allow nulls inside array & entire field nullable
    Results: (string | null)[];
}
 
@ObjectType()
export class SimpleEntityResultType {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => [SimpleEntityOutputType])
    Results: SimpleEntityOutputType[];
}

@ObjectType()
export class SimpleEntityOutputType {
    @Field(() => String)
    ID: string;

    @Field(() => String)
    Name: string;

    @Field(() => String, { nullable: true })
    Description?: string;

    @Field(() => String)
    SchemaName: string;

    @Field(() => String)
    BaseView: string;

    @Field(() => String)
    BaseTable: string;

    @Field(() => String, { nullable: true })
    CodeName?: string;

    @Field(() => String, { nullable: true })
    ClassName?: string;

    @Field(() => [SimpleEntityFieldOutputType])
    Fields: SimpleEntityFieldOutputType[];
}

@ObjectType()
export class SimpleEntityFieldOutputType {
    @Field(() => String)
    ID: string;

    @Field(() => String)
    Name: string;

    @Field(() => String, { nullable: true })
    Description?: string;

    @Field(() => String)
    Type: string;

    @Field(() => Boolean)
    AllowsNull: boolean;

    @Field(() => Number)
    MaxLength: number;
}

/**
 * General purpose resolver for fetching different kinds of data payloads for SYSTEM users only.
 */
export class GetDataResolver {
    /**
     * This query will sync the specified items with the existing system. Items will be processed in order and the results of each operation will be returned in the Results array within the return value.
     * @param items - an array of ActionItemInputType objects that specify the action to be taken on the specified entity with the specified primary key and the JSON representation of the field values. 
     * @param token - the short-lived access token that is required to perform this operation.
     */
    @RequireSystemUser()
    @Query(() => GetDataOutputType)
    async GetData(
    @Arg('input', () => GetDataInputType) input: GetDataInputType,
    @Ctx() context: AppContext
    ): Promise<GetDataOutputType> {
        try { 
            LogStatusEx({
                message: `GetDataResolver.GetData() ---- IMPORTANT - temporarily using the same connection as rest of the server, we need to separately create a READ ONLY CONNECTION and pass that in the AppContext so we can use that special connection here to ensure we are using a lower privileged connection for this operation to prevent mutation from being possible.`,
                verboseOnly: true,
            });
            LogStatus(`GetData invoked: ${input.Queries.length} queries`);

            // validate the token (never echo the raw token into error messages or logs — Token is @NoLog)
            if (!IsTokenValid(input.Token)) {
                throw new Error('Access token is not valid or has expired');
            }

            // Prefer the Read-Only provider so execution travels through provider RLS session stamping
            // and platform routing; fall back to ExecuteSQLWithPool over the explicit Read-Only pool.
            const roProvider = context.providers ? GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: false }) : null;
            const readOnlyDataSource = roProvider ? null : GetReadOnlyDataSource(context.dataSources, { allowFallbackToReadWrite: false });
            if (!roProvider && !readOnlyDataSource) {
                throw new Error('Read-only data source not found');
            }

            // Resolve composition tokens in queries before execution.
            // Queries may contain {{query:"CategoryPath/QueryName(params)"}} tokens that
            // reference reusable queries. These must be resolved to CTEs before raw SQL execution.
            const compositionEngine = new QueryCompositionEngine();
            const platform = GetDbType();
            const systemUser = await GetSystemUser();

            // Execute all queries in parallel, but execute each individual query in its own try catch block so that if one fails, the others can still be processed
            // and also so that we can capture the error message for each query and return it
            const results = await Promise.allSettled(
                input.Queries.map(async (query) => {
                    try {
                        // Resolve composition tokens if present
                        let resolvedSQL = query;
                        if (compositionEngine.HasCompositionTokens(query)) {
                            const compositionResult = compositionEngine.ResolveComposition(query, platform, systemUser);
                            resolvedSQL = compositionResult.ResolvedSQL;
                        }

                        // Defense-in-depth: even system-token holders get SELECT-only SQL here.
                        // The read-only pool is the primary control, but if it is ever
                        // misconfigured to a read-write login this validator still refuses DML/DDL
                        // (mirrors AdhocQueryResolver). The validator reads exactly the text that
                        // runs: it is trimmed here as validate() trims it, and literal \n sequences
                        // are not rewritten as ValidateFullQuery would.
                        const sqlToRun = resolvedSQL.trim();
                        const validation = SQLExpressionValidator.Instance.validate(sqlToRun, { context: 'full_query', Dialect: platform });
                        if (!validation.valid) {
                            return { result: null, error: validation.error || 'SQL validation failed' };
                        }

                        const rows = roProvider
                            ? await roProvider.ExecuteSQL<Record<string, unknown>>(sqlToRun, undefined, { description: 'GetDataResolver.GetData' }, systemUser)
                            : await SQLServerDataProvider.ExecuteSQLWithPool(readOnlyDataSource!, sqlToRun, undefined, systemUser);
                        return { result: rows, error: null };
                    } catch (err) {
                        // Extract clean SQL error message
                        let errorMessage = err instanceof Error ? err.message : String(err);

                        // SQL Server errors often have additional context in properties
                        // Try to get more context from the error object
                        interface SqlServerErrorContext {
                            precedingErrors?: Array<{ message?: string }>;
                            lineNumber?: number;
                        }
                        if (err && typeof err === 'object') {
                            const sqlError = err as SqlServerErrorContext;

                            // SQL Server error objects may have a 'procName' with the problematic token
                            // or 'lineNumber' and other useful properties
                            if (sqlError.precedingErrors && sqlError.precedingErrors.length > 0) {
                                // Sometimes the error has preceding errors with better context
                                const precedingError = sqlError.precedingErrors[0];
                                if (precedingError.message) {
                                    errorMessage = precedingError.message;
                                }
                            }

                            // Enhance error message with line number if available
                            if (sqlError.lineNumber && sqlError.lineNumber > 0) {
                                errorMessage = `${errorMessage} (Line ${sqlError.lineNumber})`;
                            }
                        }

                        // SQL Server errors often have the format "message\nstatement"
                        // Extract just the first line which contains the actual error
                        const firstLine = errorMessage.split('\n')[0];
                        if (firstLine) {
                            errorMessage = firstLine.trim();
                        }

                        return { result: null, error: errorMessage };
                    }
                })
            );

            // Extract results and errors from the promises
            const processedResults = results.map((res) => res.status === "fulfilled" ? res.value.result : null);
            const errorMessages = results.map((res) => res.status === "fulfilled" ? res.value.error : res.reason);

            // record the use of the token
            const returnVal = { Success: errorMessages.filter((e) => e !== null).length === 0, 
                                Results: processedResults.map((r) => JSON.stringify(r)), 
                                Queries: input.Queries, 
                                ErrorMessages: errorMessages }

            RecordTokenUse(input.Token, {
                QueryCount: input.Queries.length,
                Success: returnVal.Success,
                ErrorCount: errorMessages.filter((e) => e !== null).length,
            });

            // Success below is derived from having no errorMessages, check that array
            return returnVal;
        } 
        catch (err) {
            LogError(err);
            const msg = err instanceof Error ? err.message : String(err);
            return { Success: false, ErrorMessages: [msg], Results: [], Queries: input.Queries };
        }
    }

    @RequireSystemUser()
    @Query(() => SimpleEntityResultType)
    async GetAllEntities(
    @Ctx() context: AppContext
    ): Promise<SimpleEntityResultType> {
        try {
            // System-key contexts often only have a read-write provider configured;
            // without the fallback, GetReadOnlyProvider returns null and `md.Entities`
            // throws TypeError. Every other resolver passes this option — adding it
            // here brings the call into line with the rest of the codebase.
            const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
            const result = md.Entities.map((e) => {
                return { 
                    ID: e.ID, 
                    Name: e.Name,
                    Description: e.Description, 
                    SchemaName: e.SchemaName,
                    BaseView: e.BaseView,
                    BaseTable: e.BaseTable,
                    CodeName: e.CodeName,
                    ClassName: e.ClassName,
                    Fields: e.Fields.map((f) => {
                        return { 
                            ID: f.ID, 
                            Name: f.Name, 
                            Description: f.Description, 
                            Type: f.Type,
                            AllowsNull: f.AllowsNull,
                            MaxLength: f.MaxLength,
                        };
                    })
                }
            });
            return { Success: true, Results: result };
        } 
        catch (err) {
            LogError(err);
            const msg = err instanceof Error ? err.message : String(err);
            return { Success: false, ErrorMessage: msg, Results: [] };
        }
    }


}
 

export type TokenUsePayload = Record<string, string | number | boolean | null | undefined | object>;

export class TokenUseLog {
    Token: string;
    UsedAt: Date;
    UsePayload: TokenUsePayload;
}
/**
 * Used to track all active access tokens that are requested by anyone within the server to be able to send to external services that can
 * in turn call back to the GetDataResolver to get data from the server. This is an extra security layer to ensure that tokens are short 
 * lived compared to the system level API key which rotates but less frequently.
 */
export class GetDataAccessToken {
    Token: string;
    ExpiresAt: Date;
    RequstedAt: Date;
    /**
     * Can be used to store any payload to identify who requested the creation of the token, for example Skip might use this to put in a conversation ID to know which conversation a request is coming back for.
     */
    RequestorPayload?: TokenUsePayload;
    TokenUses: TokenUseLog[];
}
const __accessTokens: GetDataAccessToken[] = [];
/** Precomputed SHA-256 digests keyed by active GetDataAccessToken instance to avoid re-hashing on every lookup. */
const __accessTokenDigests = new Map<GetDataAccessToken, Buffer>();
const __defaultTokenLifeSpan = 1000 * 60 * 5; // 5 minutes

/**
 * Non-short-circuiting constant-time scan over active access tokens: hashes the presented token
 * once and compares against every precomputed stored token digest with `timingSafeEqual` without
 * breaking early, so neither prefix similarity, token length, nor array index leaks through timing.
 */
function findMatchingAccessTokenIndex(token: string): number {
    if (typeof token !== 'string' || token.length === 0) {
        return -1;
    }
    const targetDigest = createHash('sha256').update(token).digest();
    let matchedIndex = -1;
    for (let i = 0; i < __accessTokens.length; i++) {
        const entry = __accessTokens[i];
        let candidateDigest = __accessTokenDigests.get(entry);
        if (!candidateDigest) {
            candidateDigest = createHash('sha256').update(entry.Token).digest();
            __accessTokenDigests.set(entry, candidateDigest);
        }
        if (timingSafeEqual(candidateDigest, targetDigest)) {
            matchedIndex = i;
        }
    }
    return matchedIndex;
}

/**
 * Removes every token whose `ExpiresAt` has already passed (and its `TokenUses`
 * log along with it). Without this sweep `__accessTokens` grows forever — nothing
 * else in this module ever removes an expired token, `deleteAccessToken()` has no
 * production caller (tokens are consumed implicitly via short-lived `GetData`
 * calls, never explicitly released by the requesting system), and `isTokenValid()`
 * only checks the expiry timestamp without pruning it. Called from
 * `registerAccessToken()` — the natural "allocation" moment — so the array
 * self-bounds to roughly "tokens registered within one lifespan window" instead
 * of growing with total lifetime registrations (Memory Leak Audit Round 7,
 * Critical finding).
 * @param now injectable for tests; defaults to the real current time
 */
export function PruneExpiredTokens(now: Date = new Date()): void {
    for (let i = __accessTokens.length - 1; i >= 0; i--) {
        if (__accessTokens[i].ExpiresAt <= now) {
            const [removed] = __accessTokens.splice(i, 1);
            if (removed) {
                __accessTokenDigests.delete(removed);
            }
        }
    }
}

/** @deprecated Use {@link PruneExpiredTokens}. */
export function pruneExpiredTokens(now: Date = new Date()): void {
    return PruneExpiredTokens(now);
}

/** Number of tokens currently tracked (post-sweep, at last mutation). Exposed for tests/diagnostics. */
export function GetAccessTokenCount(): number {
    return __accessTokens.length;
}

/** @deprecated Use {@link GetAccessTokenCount}. */
export function getAccessTokenCount(): number {
    return GetAccessTokenCount();
}

export function RegisterAccessToken(token?: string, lifeSpan: number = __defaultTokenLifeSpan, requestorPayload?: TokenUsePayload): GetDataAccessToken {
    PruneExpiredTokens();

    const tokenToUse = token || uuidv4();

    if (TokenExists(tokenToUse)) {
        // should never happen if we used the uuidv4() function but could happen if someone tries to use a custom token
        throw new Error('Access token already exists');
    }

    const newToken = new GetDataAccessToken();
    newToken.Token = tokenToUse;
    newToken.ExpiresAt = new Date(new Date().getTime() + lifeSpan);
    newToken.RequstedAt = new Date();
    newToken.RequestorPayload = requestorPayload;
    __accessTokens.push(newToken);
    __accessTokenDigests.set(newToken, createHash('sha256').update(tokenToUse).digest());
    return newToken;
}

/** @deprecated Use {@link RegisterAccessToken}. */
export function registerAccessToken(token?: string, lifeSpan: number = __defaultTokenLifeSpan, requestorPayload?: TokenUsePayload): GetDataAccessToken {
    return RegisterAccessToken(token, lifeSpan, requestorPayload);
}
export function DeleteAccessToken(token: string) {
    const index = findMatchingAccessTokenIndex(token);
    if (index >= 0) {
        const [removed] = __accessTokens.splice(index, 1);
        if (removed) {
            __accessTokenDigests.delete(removed);
        }
    }
    else {
        throw new Error('Access token does not exist');
    }
}

/** @deprecated Use {@link DeleteAccessToken}. */
export function deleteAccessToken(token: string) {
    return DeleteAccessToken(token);
}
export function TokenExists(token: string) {
    return findMatchingAccessTokenIndex(token) >= 0;
}

/** @deprecated Use {@link TokenExists}. */
export function tokenExists(token: string) {
    return TokenExists(token);
}
export function IsTokenValid(token: string) {
    const index = findMatchingAccessTokenIndex(token);
    if (index >= 0) {
        return __accessTokens[index].ExpiresAt > new Date();
    }
    return false;
}

/** @deprecated Use {@link IsTokenValid}. */
export function isTokenValid(token: string) {
    return IsTokenValid(token);
} 

/** Maximum number of use logs kept per token to prevent unbounded memory growth. */
export const MAX_TOKEN_USES_PER_TOKEN = 100;

export function RecordTokenUse(token: string, usePayload: TokenUsePayload) {
    const index = findMatchingAccessTokenIndex(token);
    if (index >= 0) {
        const t = __accessTokens[index];
        if (!t.TokenUses) {
            t.TokenUses = [];
        }
        if (t.TokenUses.length >= MAX_TOKEN_USES_PER_TOKEN) {
            t.TokenUses.shift();
        }
        t.TokenUses.push({ Token: t.Token, UsedAt: new Date(), UsePayload: usePayload });
    }
    else {
        throw new Error('Access token does not exist');
    }
}

/** @deprecated Use {@link RecordTokenUse}. */
export function recordTokenUse(token: string, usePayload: TokenUsePayload) {
    return RecordTokenUse(token, usePayload);
}

/** Helper exposed for tests to inspect token uses without exposing internal array. */
export function GetTokenUsesForTest(token: string): ReadonlyArray<{ UsedAt: Date; UsePayload: TokenUsePayload }> | undefined {
    const index = findMatchingAccessTokenIndex(token);
    if (index >= 0) {
        return __accessTokens[index].TokenUses;
    }
    return undefined;
}
