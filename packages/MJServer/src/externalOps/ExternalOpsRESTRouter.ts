/**
 * @fileoverview Hardened external Remote Operations REST router (`/api/v1/ops/:opName`).
 *
 * Security invariants:
 *  - Dispatches strictly under `Channel: 'ExternalREST'`, enforcing
 *    `EffectiveExposureTier IN ('AuthenticatedExternal', 'PublicAnonymous')` via
 *    `DispatchRemoteOperationInProcess`. `Internal` operations are unconditionally refused.
 *  - `GET /:opName` is ONLY permitted when ALL three hold:
 *      1. Request carries NO authentication or cookie headers (`Authorization`, `x-api-key`,
 *         `x-mj-api-key`, `Cookie`).
 *      2. Operation's effective `ExposureTier === 'PublicAnonymous'`.
 *      3. Operation's effective `SideEffectClass === 'Read'`.
 *    All other `GET` requests are refused with HTTP `405 Method Not Allowed` (`Allow: POST`).
 *  - `POST /:opName` enforces:
 *      - Strict `Content-Type: application/json` (`415` otherwise)
 *      - Origin/CSRF validation (`403` on disallowed `Origin` / `Referer`)
 *      - Pre-parse stream byte cap (`413 Payload Too Large` before `JSON.parse`)
 *      - `Cache-Control: private, no-store`, `Pragma: no-cache`, `Vary: Authorization, Origin`
 *  - Consistent HTTP status mapping and SQL/stack error redaction.
 *
 * @module @memberjunction/server
 */
import express, { type Request, type Response, type Router } from 'express';
import {
    BaseRemotableOperation,
    ComputeEffectiveRemoteOpPolicy,
    REMOTE_OP_RESULT_CODES,
    RedactRemoteOperationErrorMessage,
    RemoteOperationGovernanceRegistry,
    type IMetadataProvider,
    type IRemoteOperationProvider,
    type RemoteOpCodeDeclaration,
    type RemoteOpResult,
} from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { ReadRequestOrigin } from '../requestOrigin.js';
import { InstallRemoteOperationServerGovernance } from '../operations/RemoteOperationServerGovernance.js';
import { DEFAULT_EXTERNAL_OPS_MAX_INPUT_BYTES } from '../externalOpsConfigUnits.js';
import {
    RequestHasAuthOrCookieHeaders,
    ValidateExternalOpsOrigin,
} from './ExternalOpsAuthMiddleware.js';
import type { ExternalOpsSurfaceOptions } from './ExternalOpsConstants.js';

const VALID_OPERATION_KEY_PATTERN = /^[A-Za-z0-9_.-]{1,200}$/;

/** Options for {@link CreateExternalOpsRESTRouter}. */
export interface CreateExternalOpsRESTRouterOptions {
    /** Resolves an isolated per-request `IMetadataProvider` for each HTTP call. */
    ResolveProvider: (req: Request) => Promise<IMetadataProvider & IRemoteOperationProvider>;
    /** Surface security options (origin allowlist, max body size). */
    Config?: ExternalOpsSurfaceOptions;
}

/**
 * Maps a `RemoteOpResult.ResultCode` to a clean REST HTTP status code.
 */
export function MapRemoteOpResultCodeToHttpStatus(result: RemoteOpResult<unknown>): number {
    if (result.Success) {
        return 200;
    }
    switch (result.ResultCode) {
        case REMOTE_OP_RESULT_CODES.UNAUTHENTICATED:
        case REMOTE_OP_RESULT_CODES.NO_USER:
            return 401;
        case REMOTE_OP_RESULT_CODES.FORBIDDEN:
        case REMOTE_OP_RESULT_CODES.FORBIDDEN_EXTERNAL_SURFACE:
        case REMOTE_OP_RESULT_CODES.FORBIDDEN_PRINCIPAL_CLASS:
        case REMOTE_OP_RESULT_CODES.SCOPE_DENIED:
        case REMOTE_OP_RESULT_CODES.AUTHORIZATION_DENIED:
            return 403;
        case REMOTE_OP_RESULT_CODES.UNKNOWN_OPERATION:
        case REMOTE_OP_RESULT_CODES.NOT_FOUND:
            return 404;
        case REMOTE_OP_RESULT_CODES.METHOD_NOT_ALLOWED:
            return 405;
        case REMOTE_OP_RESULT_CODES.CONTRACT_MISMATCH:
            return 409;
        case REMOTE_OP_RESULT_CODES.INPUT_TOO_LARGE:
            return 413;
        case 'RATE_LIMITED':
        case REMOTE_OP_RESULT_CODES.RATE_LIMIT_EXCEEDED:
            return 429;
        case REMOTE_OP_RESULT_CODES.OPERATION_DISABLED:
        case REMOTE_OP_RESULT_CODES.OPERATION_NOT_APPROVED:
        case REMOTE_OP_RESULT_CODES.OPERATION_UNAVAILABLE:
        case REMOTE_OP_RESULT_CODES.MAX_CONCURRENCY_EXCEEDED:
        case REMOTE_OP_RESULT_CODES.SERVICE_UNAVAILABLE:
            return 503;
        case REMOTE_OP_RESULT_CODES.TIMEOUT:
            return 504;
        case REMOTE_OP_RESULT_CODES.INVALID_INPUT:
        case REMOTE_OP_RESULT_CODES.INVALID_INPUT_JSON:
        case REMOTE_OP_RESULT_CODES.INVALID_INVOKE_MODE:
        case REMOTE_OP_RESULT_CODES.INVALID_OPERATION_KEY:
            return 400;
        default:
            return 500;
    }
}

/**
 * Reads a raw UTF-8 request body up to `maxBytes` BEFORE parsing JSON, aborting immediately
 * if the stream exceeds `maxBytes`.
 */
async function readBoundedRequestBody(
    req: Request,
    maxBytes: number,
): Promise<{ TooLarge: false; RawBody: string; ByteLength: number } | { TooLarge: true; ByteLength: number }> {
    // Support tests/middleware that pre-populated req.body without streaming.
    if (req.readableEnded && req.body !== undefined) {
        const serialized = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});
        const len = Buffer.byteLength(serialized, 'utf8');
        if (len > maxBytes) {
            return { TooLarge: true, ByteLength: len };
        }
        return { TooLarge: false, RawBody: serialized, ByteLength: len };
    }

    const contentLengthHeader = req.headers['content-length'];
    if (typeof contentLengthHeader === 'string') {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > maxBytes) {
            return { TooLarge: true, ByteLength: declared };
        }
    }

    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let settled = false;

        req.on('data', (chunk: Buffer | string) => {
            if (settled) {
                return;
            }
            const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
            totalBytes += buf.byteLength;
            if (totalBytes > maxBytes) {
                settled = true;
                req.pause();
                resolve({ TooLarge: true, ByteLength: totalBytes });
                return;
            }
            chunks.push(buf);
        });

        req.on('end', () => {
            if (settled) {
                return;
            }
            settled = true;
            const raw = Buffer.concat(chunks).toString('utf8');
            resolve({ TooLarge: false, RawBody: raw, ByteLength: totalBytes });
        });

        req.on('error', (err) => {
            if (settled) {
                return;
            }
            settled = true;
            reject(err);
        });
    });
}

function isJsonContentType(req: Request): boolean {
    const raw = req.headers['content-type'];
    if (typeof raw !== 'string') {
        return false;
    }
    const mediaType = raw.split(';')[0]?.trim().toLowerCase() ?? '';
    return mediaType === 'application/json' || mediaType.endsWith('+json');
}

function extractQueryInputObject(req: Request): Record<string, string | string[]> {
    const entries: Array<[string, string | string[]]> = [];
    for (const [key, val] of Object.entries(req.query ?? {})) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
            continue;
        }
        if (typeof val === 'string') {
            entries.push([key, val]);
        } else if (Array.isArray(val)) {
            const strings = val.filter((v): v is string => typeof v === 'string');
            if (strings.length > 0) {
                entries.push([key, strings]);
            }
        }
    }
    return Object.fromEntries(entries);
}

/**
 * Resolves the effective policy pre-flight for `GET /:opName` eligibility checks.
 */
async function evaluateGetEligibility(
    operationKey: string,
    provider: IMetadataProvider,
): Promise<{ Eligible: boolean; CacheTTLSeconds?: number }> {
    const opInstance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRemotableOperation>(
        BaseRemotableOperation,
        operationKey,
    );
    if (!opInstance) {
        return { Eligible: false };
    }
    const codeDecl: RemoteOpCodeDeclaration = {
        OperationKey: operationKey,
        ExposureTier: opInstance.ExposureTier,
        SideEffectClass: opInstance.SideEffectClass,
        RequiredScope: opInstance.RequiredScope,
        RequiresSystemUser: opInstance.RequiresSystemUser,
        ApplicationID: opInstance.ApplicationID,
        AuthorizationID: opInstance.AuthorizationID,
        AllowedPrincipalClasses: opInstance.AllowedPrincipalClasses,
        MaxCallsPerMinute: opInstance.MaxCallsPerMinute,
        MaxInputBytes: opInstance.MaxInputBytes,
        TimeoutMS: opInstance.TimeoutMS,
        MaxConcurrency: opInstance.MaxConcurrency,
        DefaultAuditLevel: opInstance.DefaultAuditLevel,
        ContractFingerprint: opInstance.ContractFingerprint,
    };
    const resolver = RemoteOperationGovernanceRegistry.Instance.GetMetadataResolver();
    const metadata = resolver ? await resolver.ResolveMetadata(operationKey, provider, undefined) : undefined;
    const effective = ComputeEffectiveRemoteOpPolicy(codeDecl, metadata);

    const eligible =
        effective.Invokable &&
        effective.ExposureTier === 'PublicAnonymous' &&
        effective.SideEffectClass === 'Read';
    return { Eligible: eligible, CacheTTLSeconds: effective.CacheTTLSeconds };
}

/**
 * Creates the hardened Express router for `/api/v1/ops/:opName`.
 * Mount behind {@link CreateExternalOpsAuthMiddleware} via `ApiRoute(restPath)`.
 */
export function CreateExternalOpsRESTRouter(options: CreateExternalOpsRESTRouterOptions): Router {
    InstallRemoteOperationServerGovernance();
    const router = express.Router();
    const defaultMaxInputBytes = options.Config?.DefaultMaxInputBytes ?? DEFAULT_EXTERNAL_OPS_MAX_INPUT_BYTES;

    const handleGet = async (req: Request, res: Response): Promise<void> => {
        res.setHeader('Vary', 'Authorization, Origin');
        const opName = String(req.params.opName ?? '').trim();
        if (!VALID_OPERATION_KEY_PATTERN.test(opName)) {
            res.setHeader('Cache-Control', 'private, no-store');
            res.status(400).json({
                success: false,
                resultCode: 'INVALID_OPERATION_KEY',
                errorMessage: 'Invalid operation name.',
            });
            return;
        }

        // Strict invariant: GET is NEVER allowed when any auth credential or cookie is present.
        if (RequestHasAuthOrCookieHeaders(req)) {
            res.setHeader('Allow', 'POST');
            res.setHeader('Cache-Control', 'private, no-store');
            res.status(405).json({
                success: false,
                resultCode: 'METHOD_NOT_ALLOWED',
                errorMessage: 'Authenticated operations must use POST.',
            });
            return;
        }

        try {
            const provider = await options.ResolveProvider(req);
            const eligibility = await evaluateGetEligibility(opName, provider);
            if (!eligibility.Eligible) {
                res.setHeader('Allow', 'POST');
                res.setHeader('Cache-Control', 'private, no-store');
                res.status(405).json({
                    success: false,
                    resultCode: 'METHOD_NOT_ALLOWED',
                    errorMessage: 'GET is only permitted for PublicAnonymous Read operations; use POST.',
                });
                return;
            }

            const queryInput = extractQueryInputObject(req);
            const rawBytes = Buffer.byteLength(JSON.stringify(queryInput), 'utf8');
            if (rawBytes > defaultMaxInputBytes) {
                res.setHeader('Cache-Control', 'no-store');
                res.status(413).json({
                    success: false,
                    resultCode: 'INPUT_TOO_LARGE',
                    errorMessage: `Query input exceeds maximum allowed size of ${defaultMaxInputBytes} bytes.`,
                });
                return;
            }

            const contractFingerprint =
                typeof req.headers['x-mj-contract-fingerprint'] === 'string'
                    ? req.headers['x-mj-contract-fingerprint'].trim()
                    : undefined;

            const result = await provider.RouteOperation(opName, queryInput, {
                user: undefined,
                mode: 'attached',
                contractFingerprint,
                requestOrigin: ReadRequestOrigin(req.headers.origin),
                clientIp: req.ip,
                sessionId: req.userPayload?.sessionId,
                Channel: 'ExternalREST',
                AuthMethod: 'PublicAnonymous',
                IsSystemUser: false,
                RawInputBytes: rawBytes,
                Endpoint: req.originalUrl || req.path,
                HttpMethod: 'GET',
                UserAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
            });

            if (result.Success && eligibility.CacheTTLSeconds && eligibility.CacheTTLSeconds > 0) {
                res.setHeader('Cache-Control', `public, max-age=${Math.floor(eligibility.CacheTTLSeconds)}`);
                res.setHeader('Vary', 'Origin, X-MJ-Contract-Fingerprint');
            } else {
                res.setHeader('Cache-Control', 'no-store');
            }

            const status = MapRemoteOpResultCodeToHttpStatus(result);
            res.status(status).json({
                success: result.Success,
                resultCode: result.ResultCode,
                ...(result.Output !== undefined ? { output: result.Output } : {}),
                ...(result.Handle ? { handle: result.Handle } : {}),
                ...(result.ErrorMessage ? { errorMessage: result.ErrorMessage } : {}),
            });
        } catch (err) {
            res.setHeader('Cache-Control', 'private, no-store');
            res.status(500).json({
                success: false,
                resultCode: 'ERROR',
                errorMessage: RedactRemoteOperationErrorMessage(err),
            });
        }
    };

    const handlePost = async (req: Request, res: Response): Promise<void> => {
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Vary', 'Authorization, Origin');

        const opName = String(req.params.opName ?? '').trim();
        if (!VALID_OPERATION_KEY_PATTERN.test(opName)) {
            res.status(400).json({
                success: false,
                resultCode: 'INVALID_OPERATION_KEY',
                errorMessage: 'Invalid operation name.',
            });
            return;
        }

        if (!isJsonContentType(req)) {
            res.status(415).json({
                success: false,
                resultCode: 'UNSUPPORTED_MEDIA_TYPE',
                errorMessage: 'Content-Type must be application/json.',
            });
            return;
        }

        const originCheck = ValidateExternalOpsOrigin(req, options.Config);
        if (!originCheck.Allowed) {
            res.status(403).json({
                success: false,
                resultCode: 'FORBIDDEN',
                errorMessage: originCheck.Reason ?? 'Origin not permitted.',
            });
            return;
        }

        try {
            const bodyRead = await readBoundedRequestBody(req, defaultMaxInputBytes);
            if (bodyRead.TooLarge === true) {
                res.status(413).json({
                    success: false,
                    resultCode: 'INPUT_TOO_LARGE',
                    errorMessage: `Request payload exceeds maximum allowed size of ${defaultMaxInputBytes} bytes.`,
                });
                return;
            }

            let parsedInput: object | string | number | boolean | null = {};
            const trimmedBody = bodyRead.RawBody.trim();
            if (trimmedBody.length > 0) {
                try {
                    parsedInput = JSON.parse(trimmedBody) as object | string | number | boolean | null;
                } catch (parseErr) {
                    res.status(400).json({
                        success: false,
                        resultCode: 'INVALID_INPUT_JSON',
                        errorMessage: `Invalid JSON body: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
                    });
                    return;
                }
            }

            const provider = await options.ResolveProvider(req);
            const user = req.userPayload?.userRecord;
            const authMethod = req.userPayload?.AuthMethod ?? (user ? 'UserJWT' : 'PublicAnonymous');
            const contractFingerprint =
                typeof req.headers['x-mj-contract-fingerprint'] === 'string'
                    ? req.headers['x-mj-contract-fingerprint'].trim()
                    : undefined;

            const result = await provider.RouteOperation(opName, parsedInput, {
                user,
                mode: 'attached',
                contractFingerprint,
                requestOrigin: ReadRequestOrigin(req.headers.origin),
                clientIp: req.ip,
                sessionId: req.userPayload?.sessionId,
                apiKeyHash: req.userPayload?.apiKeyHash,
                Channel: 'ExternalREST',
                AuthMethod: authMethod,
                IsSystemUser: req.userPayload?.isSystemUser,
                RawInputBytes: bodyRead.ByteLength,
                Endpoint: req.originalUrl || req.path,
                HttpMethod: 'POST',
                UserAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
            });

            const status = MapRemoteOpResultCodeToHttpStatus(result);
            res.status(status).json({
                success: result.Success,
                resultCode: result.ResultCode,
                ...(result.Output !== undefined ? { output: result.Output } : {}),
                ...(result.Handle ? { handle: result.Handle } : {}),
                ...(result.ErrorMessage ? { errorMessage: result.ErrorMessage } : {}),
            });
        } catch (err) {
            res.status(500).json({
                success: false,
                resultCode: 'ERROR',
                errorMessage: RedactRemoteOperationErrorMessage(err),
            });
        }
    };

    router.get('/:opName', (req, res) => {
        void handleGet(req, res);
    });
    router.post('/:opName', (req, res) => {
        void handlePost(req, res);
    });

    // Reject all other HTTP verbs explicitly with 405.
    router.all('/:opName', (_req, res) => {
        res.setHeader('Allow', 'GET, POST');
        res.setHeader('Cache-Control', 'private, no-store');
        res.status(405).json({
            success: false,
            resultCode: 'METHOD_NOT_ALLOWED',
            errorMessage: 'Only POST (and GET for PublicAnonymous Read operations) is supported.',
        });
    });

    return router;
}
