/**
 * @fileoverview Pruned, isolated external Remote Operations GraphQL surface (`/graphql/ops`).
 *
 * Security boundary:
 *  - Builds a completely separate HTTP-only TypeGraphQL schema containing ONLY:
 *      - Query: `ExternalOpsHealth`
 *      - Mutation: `ExecuteRemoteOperation` (dispatched strictly with `Channel: 'ExternalGraphQL'`)
 *  - Generic entity/view/query/CRUD resolvers (`RunView`, `RunViews`, `Get*`, `Create*`, `Update*`,
 *    `Delete*`, `TransactionGroup`, `RunQuery`, etc.) LITERALLY DO NOT EXIST in this schema.
 *  - The central dispatcher (`DispatchRemoteOperationInProcess`) enforces `Channel: 'ExternalGraphQL'`,
 *    requiring `EffectiveExposureTier IN ('AuthenticatedExternal', 'PublicAnonymous')` so `Internal`
 *    operations (including `MJ.SaveEntityGraph`) are unconditionally refused.
 *
 * @module @memberjunction/server
 */
import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@as-integrations/express5';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import BodyParser from 'body-parser';
import { GraphQLSchema } from 'graphql';
import {
    Arg,
    Ctx,
    Field,
    Mutation,
    ObjectType,
    Query,
    Resolver,
    buildSchemaSync,
} from 'type-graphql';
import {
    REMOTE_OP_RESULT_CODES,
    RedactRemoteOperationErrorMessage,
    type RemoteOpInvokeMode,
} from '@memberjunction/core';
import type { AppContext } from '../types.js';
import { GetReadWriteProvider } from '../util.js';
import { AssertNotImpersonationSession } from '../auth/impersonationGuard.js';
import { RefuseImpersonationSessions } from '../auth/scopeLimitedAccess.js';
import {
    ExecuteRemoteOperationInput,
    ExecuteRemoteOperationResultType,
} from '../resolvers/ExecuteRemoteOperationResolver.js';
import { InstallRemoteOperationServerGovernance } from '../operations/RemoteOperationServerGovernance.js';
import { DEFAULT_EXTERNAL_OPS_MAX_INPUT_BYTES } from '../externalOpsConfigUnits.js';
import { ValidateExternalOpsOrigin } from './ExternalOpsAuthMiddleware.js';
import type { ExternalOpsSurfaceOptions } from './ExternalOpsConstants.js';

/** Minimal health response exposed on the pruned `/graphql/ops` surface. */
@ObjectType()
export class ExternalOpsHealthType {
    @Field(() => Boolean)
    Ok!: boolean;

    @Field(() => String)
    Surface!: string;
}

/**
 * Isolated HTTP-only TypeGraphQL resolver mounted ONLY on `/graphql/ops`.
 * Dispatches strictly with `Channel: 'ExternalGraphQL'`.
 */
@Resolver()
export class ExternalOpsGraphQLResolver {
    @Query(() => ExternalOpsHealthType)
    public ExternalOpsHealth(): ExternalOpsHealthType {
        return { Ok: true, Surface: 'External' };
    }

    @RefuseImpersonationSessions()
    @Mutation(() => ExecuteRemoteOperationResultType)
    public async ExecuteRemoteOperation(
        @Arg('input', () => ExecuteRemoteOperationInput) input: ExecuteRemoteOperationInput,
        @Ctx() ctx: AppContext,
    ): Promise<ExecuteRemoteOperationResultType> {
        InstallRemoteOperationServerGovernance();
        AssertNotImpersonationSession(ctx.userPayload, 'ExternalOps.ExecuteRemoteOperation');

        try {
            const key = input.operationKey?.trim();
            if (!key) {
                return externalFail(REMOTE_OP_RESULT_CODES.INVALID_OPERATION_KEY, 'operationKey is required.');
            }

            const rawInputJson = input.inputJSON ?? '{}';
            const rawInputBytes = Buffer.byteLength(rawInputJson, 'utf8');

            let parsedInput: object | string | number | boolean | null;
            try {
                parsedInput = rawInputJson ? (JSON.parse(rawInputJson) as object | string | number | boolean | null) : {};
            } catch (e) {
                return externalFail(
                    REMOTE_OP_RESULT_CODES.INVALID_INPUT_JSON,
                    `Invalid input JSON: ${e instanceof Error ? e.message : String(e)}`,
                );
            }

            const provider = GetReadWriteProvider(ctx.providers);
            const user = ctx.userPayload?.userRecord;
            const authMethod = ctx.userPayload?.AuthMethod ?? (user ? 'UserJWT' : 'PublicAnonymous');

            const result = await provider.RouteOperation(key, parsedInput, {
                user,
                mode: (input.invokeMode === undefined ? 'attached' : input.invokeMode) as RemoteOpInvokeMode,
                contractFingerprint: input.contractFingerprint?.trim(),
                requestOrigin: ctx.RequestOrigin,
                clientIp: ctx.ClientIp,
                sessionId: ctx.userPayload?.sessionId,
                apiKeyHash: ctx.userPayload?.apiKeyHash,
                Channel: 'ExternalGraphQL',
                AuthMethod: authMethod,
                IsSystemUser: ctx.userPayload?.isSystemUser,
                RawInputBytes: rawInputBytes,
                Endpoint: '/graphql/ops',
                HttpMethod: 'POST',
                UserAgent: ctx.UserAgent,
            });

            return {
                success: result.Success,
                resultCode: result.ResultCode,
                outputJSON: result.Output !== undefined ? JSON.stringify(result.Output) : undefined,
                handle: result.Handle,
                errorMessage: result.ErrorMessage,
            };
        } catch (e) {
            return externalFail(REMOTE_OP_RESULT_CODES.EXECUTION_ERROR, RedactRemoteOperationErrorMessage(e));
        }
    }
}

function externalFail(resultCode: string, errorMessage: string): ExecuteRemoteOperationResultType {
    return { success: false, resultCode, errorMessage };
}

/**
 * Builds the pruned external operations GraphQL schema exposing ONLY `ExternalOpsHealth` and
 * `ExecuteRemoteOperation` — zero entity/view/query CRUD fields and zero unmounted subscriptions.
 */
export function BuildExternalOpsGraphQLSchema(): GraphQLSchema {
    return buildSchemaSync({
        resolvers: [ExternalOpsGraphQLResolver],
        validate: false,
    });
}

/** Options for creating the isolated `/graphql/ops` Express middleware stack. */
export interface CreateExternalOpsGraphQLMiddlewareOptions {
    /** Per-request `AppContext` factory (typically MJServer's `contextFunction`). */
    ContextFactory: (args: { req: Request; res: Response }) => Promise<AppContext>;
    /** Surface security options (origin checks, max payload bytes, publicUrl). */
    Config?: ExternalOpsSurfaceOptions;
    /** Enable GraphQL introspection on `/graphql/ops` (defaults to `false` in production). */
    Introspection?: boolean;
}

/**
 * Builds and starts a dedicated ApolloServer over the pruned external ops schema and returns
 * the hardened Express middleware chain to mount at `ApiRoute(graphqlPath)`.
 */
export async function CreateExternalOpsGraphQLMiddleware(
    options: CreateExternalOpsGraphQLMiddlewareOptions,
): Promise<{
    Schema: GraphQLSchema;
    Server: ApolloServer<AppContext>;
    Middlewares: RequestHandler[];
}> {
    InstallRemoteOperationServerGovernance();
    const schema = BuildExternalOpsGraphQLSchema();
    const server = new ApolloServer<AppContext>({
        schema,
        introspection: options.Introspection ?? process.env.NODE_ENV !== 'production',
        includeStacktraceInErrorResponses: false,
        plugins: [
            {
                async requestDidStart() {
                    return {
                        async willSendResponse({ response }) {
                            response.http.headers.set('cache-control', 'private, no-store');
                            response.http.headers.set('pragma', 'no-cache');
                            response.http.headers.set('vary', 'Authorization, Origin');
                        },
                    };
                },
            },
        ],
    });
    await server.start();

    const maxInputBytes = options.Config?.DefaultMaxInputBytes ?? DEFAULT_EXTERNAL_OPS_MAX_INPUT_BYTES;
    // Account for worst-case 4x escaping expansion when embedding `inputJSON` as an inline GraphQL
    // string literal inside a JSON HTTP request body (each `"` / `\` escapes twice: `\"` -> `\\\"`),
    // plus GraphQL query/variables envelope overhead. Exact decoded `inputJSON` bytes are still
    // strictly enforced per operation in `DispatchRemoteOperationInProcess`.
    const graphqlEnvelopeOverheadBytes = 16_384; // ProtocolLimit: 16 KiB headroom for GraphQL query wrapper around escaped inputJSON
    const graphqlStringEscapeFactor = 4; // ProtocolLimit: inline GraphQL string literal inside JSON request body expands quotes/backslashes up to 4x
    const bodyLimitBytes = maxInputBytes * graphqlStringEscapeFactor + graphqlEnvelopeOverheadBytes;

    const securityHeadersAndOriginGuard: RequestHandler = (req: Request, res: Response, next: NextFunction): void => {
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Vary', 'Authorization, Origin');

        if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
            const originCheck = ValidateExternalOpsOrigin(req, options.Config);
            if (!originCheck.Allowed) {
                res.status(403).json({
                    errors: [{ message: originCheck.Reason ?? 'Origin not permitted.' }],
                });
                return;
            }
        }
        next();
    };

    const ensureBody: RequestHandler = (req: Request, _res: Response, next: NextFunction): void => {
        if (req.body === undefined) {
            req.body = {};
        }
        next();
    };

    const bodySizeErrorHandler = (err: unknown, _req: Request, res: Response, next: NextFunction): void => {
        const status =
            typeof err === 'object' && err !== null && 'status' in err
                ? Number((err as { status?: unknown }).status)
                : 0;
        const type =
            typeof err === 'object' && err !== null && 'type' in err
                ? String((err as { type?: unknown }).type)
                : '';
        if (status === 413 || type === 'entity.too.large') {
            res.status(413).json({
                errors: [{ message: `Request body exceeds maximum allowed size (${bodyLimitBytes} bytes).` }],
            });
            return;
        }
        if (status === 400 && type === 'entity.parse.failed') {
            res.status(400).json({
                errors: [{ message: 'Invalid JSON request body.' }],
            });
            return;
        }
        next(err);
    };

    const middlewares: RequestHandler[] = [
        securityHeadersAndOriginGuard,
        BodyParser.json({ limit: bodyLimitBytes }),
        bodySizeErrorHandler as unknown as RequestHandler,
        ensureBody,
        expressMiddleware(server, {
            context: async ({ req, res }) => options.ContextFactory({ req, res }),
        }),
    ];

    return { Schema: schema, Server: server, Middlewares: middlewares };
}
