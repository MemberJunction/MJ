/**
 * @fileoverview Unified dispatch-layer governance & in-process execution for Remote Operations.
 *
 * Every Remote Operation transport (`GraphQL`, `ExternalGraphQL`, `ExternalREST`, `MCP`, `A2A`, and
 * server `InProcess` callers via `DatabaseProviderBase.InternalRouteOperation`) converges here so
 * kill-switches, exposure tiers, input-size bounds, principal classes, fail-closed API-key scopes,
 * `MJ: Authorizations`, rate limits, concurrency caps, timeouts, error redaction, and audit logging
 * cannot be bypassed by any channel.
 *
 * @module @memberjunction/core
 */

import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { AuthorizationEvaluator } from './authEvaluator';
import { BaseRemotableOperation, RemoteOpServerContext } from './baseRemotableOperation';
import { ServerOperationScopeManager } from './entityLifecyclePolicy';
import {
    IMetadataProvider,
    RemoteOpChannel,
    RemoteOpInvokeOptions,
    RemoteOpPrincipalClass,
    RemoteOpResult,
    RemoteOpScopeRequirement,
} from './interfaces';
import { LogError } from './logging';
import {
    ComputeEffectiveRemoteOpPolicy,
    DEFAULT_EXTERNAL_MAX_INPUT_BYTES,
    DEFAULT_FALLBACK_API_KEY_SCOPE,
    EffectiveRemoteOpPolicy,
    GetProviderIsolationKey,
    IsExternalRemoteOpChannel,
    IsValidRemoteOpInvokeMode,
    NormalizeRemoteOpInvokeMode,
    PublicRemoteOperationError,
    REMOTE_OP_RATE_LIMIT_WINDOW_MS,
    REMOTE_OP_RESULT_CODES,
    RedactRemoteOperationErrorMessage,
    RemoteOpCodeDeclaration,
    RemoteOperationGovernanceRegistry,
    ResolveRemoteOpPrincipalClass,
    SanitizeRemoteOpInput,
} from './remoteOperationGovernance';
import { UserInfo } from './securityInfo';

/** Computes the UTF-8 byte length of a string in both Node and browser environments. */
function utf8ByteLength(text: string): number {
    if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
        return Buffer.byteLength(text, 'utf8');
    }
    return new TextEncoder().encode(text).byteLength;
}

/** Measures serialized payload bytes, preferring the pre-measured wire byte length when supplied. */
function measureInputBytes(input: unknown, rawInputBytes: number | undefined): number {
    if (typeof rawInputBytes === 'number' && Number.isFinite(rawInputBytes) && rawInputBytes >= 0) {
        return rawInputBytes;
    }
    const serialized = JSON.stringify(input ?? null);
    return serialized ? utf8ByteLength(serialized) : 0;
}

/** Builds a failed result envelope. */
function failResult<TOutput>(resultCode: string, errorMessage: string): RemoteOpResult<TOutput> {
    return { Success: false, ResultCode: resultCode, ErrorMessage: errorMessage };
}

/** Extracts the Code Floor declaration from an instantiated operation. */
export function ExtractRemoteOpCodeDeclaration<TInput, TOutput>(
    op: BaseRemotableOperation<TInput, TOutput>,
    fallbackKey: string,
): RemoteOpCodeDeclaration {
    return {
        OperationKey: op.OperationKey || fallbackKey,
        ExposureTier: op.ExposureTier,
        SideEffectClass: op.SideEffectClass,
        RequiredScope: op.RequiredScope,
        RequiresSystemUser: op.RequiresSystemUser,
        ApplicationID: op.ApplicationID,
        AuthorizationID: op.AuthorizationID,
        AllowedPrincipalClasses: op.AllowedPrincipalClasses,
        MaxCallsPerMinute: op.MaxCallsPerMinute,
        MaxInputBytes: op.MaxInputBytes,
        TimeoutMS: op.TimeoutMS,
        MaxConcurrency: op.MaxConcurrency,
        DefaultAuditLevel: op.DefaultAuditLevel,
        ContractFingerprint: op.ContractFingerprint,
    };
}

/**
 * Resolves the real Code Floor declaration for an explicitly registered `BaseRemotableOperation`
 * subclass in `ClassFactory`, or `undefined` when no executable class is registered under `operationKey`.
 */
export function ResolveRegisteredRemoteOpCodeDeclaration(operationKey: string): RemoteOpCodeDeclaration | undefined {
    const trimmedKey = operationKey?.trim();
    if (!trimmedKey) {
        return undefined;
    }
    const registration = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, trimmedKey);
    if (!registration) {
        return undefined;
    }
    const op = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRemotableOperation<unknown, unknown>>(
        BaseRemotableOperation,
        trimmedKey,
    );
    return op ? ExtractRemoteOpCodeDeclaration(op, trimmedKey) : undefined;
}

/** True when `user` is a scope-limited principal (anonymous or resource-scoped magic link). */
function isScopeLimitedUser(user: UserInfo | undefined): boolean {
    if (!user) {
        return true;
    }
    if (user.IsMagicLinkAnonymous) {
        return true;
    }
    return Boolean(user.MagicLinkScope?.ResourceID || user.MagicLinkScope?.ResourceType);
}

/** True when `options` / `user` represents the system principal for `RequiresSystemUser` checks. */
function isAuthorizedSystemPrincipal(
    options: RemoteOpInvokeOptions | undefined,
    user: UserInfo | undefined,
    channel: RemoteOpChannel,
): boolean {
    if (options?.IsSystemUser === true) {
        return true;
    }
    if (options?.IsSystemUser === false) {
        return false;
    }
    if (channel === 'InProcess' && user) {
        const isOwner = user.Type?.trim().toLowerCase() === 'owner';
        const isSystemIdentity =
            user.Email?.trim().toLowerCase() === 'not.set@nowhere.com' ||
            user.Name?.trim().toLowerCase() === 'system';
        return isOwner && isSystemIdentity;
    }
    return false;
}

/** Creates a zero-role anonymous `UserInfo` shell for unauthenticated `PublicAnonymous` calls. */
function buildAnonymousUserInfo(provider: IMetadataProvider): UserInfo {
    const anon = new UserInfo(provider, {
        ID: '',
        Name: 'Anonymous',
        Email: '',
        IsActive: true,
        Type: 'User',
        UserRoles: [],
    });
    anon.IsMagicLinkAnonymous = true;
    anon.AuthMethod = 'PublicAnonymous';
    return anon;
}

/** Validates channel exposure tier, input byte cap, and prototype-pollution hygiene before scope/authz. */
function enforceChannelAndInputGates<TInput, TOutput>(
    operationKey: string,
    input: TInput,
    options: RemoteOpInvokeOptions,
    channel: RemoteOpChannel,
    policy: EffectiveRemoteOpPolicy,
): { SanitizedInput?: TInput; Failure?: RemoteOpResult<TOutput> } {
    const isExternal = IsExternalRemoteOpChannel(channel);

    if (isExternal && policy.ExposureTier === 'Internal') {
        return {
            Failure: failResult<TOutput>(
                'FORBIDDEN_EXTERNAL_SURFACE',
                `Operation '${operationKey}' is not exposed on external surfaces.`,
            ),
        };
    }

    const effectiveMaxBytes = policy.MaxInputBytes ?? (isExternal ? DEFAULT_EXTERNAL_MAX_INPUT_BYTES : undefined);
    if (effectiveMaxBytes !== undefined) {
        const actualBytes = measureInputBytes(input, options?.RawInputBytes);
        if (actualBytes > effectiveMaxBytes) {
            return {
                Failure: failResult<TOutput>(
                    'INPUT_TOO_LARGE',
                    `Input payload (${actualBytes} bytes) exceeds maximum allowed size (${effectiveMaxBytes} bytes) for operation '${operationKey}'.`,
                ),
            };
        }
    }

    try {
        return { SanitizedInput: SanitizeRemoteOpInput(input) };
    } catch (err) {
        if (err instanceof PublicRemoteOperationError) {
            return { Failure: failResult<TOutput>(err.ResultCode, err.message) };
        }
        return { Failure: failResult<TOutput>('INVALID_INPUT', RedactRemoteOperationErrorMessage(err, isExternal)) };
    }
}

/** Validates principal identity, system-user requirement, magic-link confinement, and `AllowedPrincipalClasses`. */
function enforcePrincipalGates<TInput, TOutput>(
    op: BaseRemotableOperation<TInput, TOutput>,
    operationKey: string,
    options: RemoteOpInvokeOptions,
    channel: RemoteOpChannel,
    policy: EffectiveRemoteOpPolicy,
    user: UserInfo | undefined,
    principalClass: RemoteOpPrincipalClass,
    provider: IMetadataProvider,
): { EffectiveUser?: UserInfo; Failure?: RemoteOpResult<TOutput> } {
    const isSystem = isAuthorizedSystemPrincipal(options, user, channel);

    if (policy.RequiresSystemUser && !isSystem) {
        return {
            Failure: failResult<TOutput>(
                'FORBIDDEN',
                `Operation '${operationKey}' may only be invoked by the system user`,
            ),
        };
    }

    const isUnauthenticated = !user || user.AuthMethod === 'PublicAnonymous' || (user.IsMagicLinkAnonymous && !user.ID);
    if (isUnauthenticated) {
        if (policy.ExposureTier === 'PublicAnonymous' && !policy.RequiresSystemUser) {
            if (policy.AllowedPrincipalClasses && !policy.AllowedPrincipalClasses.includes('PublicAnonymous')) {
                return {
                    Failure: failResult<TOutput>(
                        'FORBIDDEN_PRINCIPAL_CLASS',
                        `Principal class 'PublicAnonymous' is not permitted for operation '${operationKey}'`,
                    ),
                };
            }
            return { EffectiveUser: buildAnonymousUserInfo(provider) };
        }
        return {
            Failure: failResult<TOutput>(
                IsExternalRemoteOpChannel(channel) ? 'UNAUTHENTICATED' : 'NO_USER',
                IsExternalRemoteOpChannel(channel)
                    ? `Authentication is required for operation '${operationKey}'`
                    : `No acting user available for operation '${operationKey}'`,
            ),
        };
    }

    if (!isSystem && isScopeLimitedUser(user)) {
        if (op.DisallowMagicLinkScope) {
            return {
                Failure: failResult<TOutput>(
                    'FORBIDDEN',
                    `Magic Link sessions cannot invoke remote operation '${operationKey}'.`,
                ),
            };
        }
        if (op.AllowScopeLimitedPrincipals !== true && policy.ExposureTier !== 'PublicAnonymous') {
            return {
                Failure: failResult<TOutput>(
                    'FORBIDDEN',
                    `Operation '${operationKey}' is not available to scope-limited sessions`,
                ),
            };
        }
    }

    if (!isSystem && policy.AllowedPrincipalClasses && !policy.AllowedPrincipalClasses.includes(principalClass)) {
        return {
            Failure: failResult<TOutput>(
                'FORBIDDEN_PRINCIPAL_CLASS',
                `Principal class '${principalClass}' is not permitted for operation '${operationKey}'`,
            ),
        };
    }

    return { EffectiveUser: user };
}

/**
 * Resolves and enforces fail-closed API-key scope requirements when `options.apiKeyHash` is present.
 * Runs strictly AFTER `IsInvokable` and input validation so disabled/malformed calls never trigger
 * expensive `GetScopeResourceIds` lookups.
 */
async function enforceApiKeyScopeGate<TInput, TOutput>(
    op: BaseRemotableOperation<TInput, TOutput>,
    operationKey: string,
    input: TInput,
    options: RemoteOpInvokeOptions,
    channel: RemoteOpChannel,
    policy: EffectiveRemoteOpPolicy,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<RemoteOpResult<TOutput> | undefined> {
    if (!options?.apiKeyHash) {
        return undefined;
    }

    const scopeAuthorizer = options.ScopeAuthorizer ?? RemoteOperationGovernanceRegistry.Instance.GetScopeAuthorizer();
    if (!scopeAuthorizer) {
        LogError(`[RemoteOperationDispatch] Refusing API-key call to '${operationKey}': no scope authorizer is registered.`);
        return failResult<TOutput>('SCOPE_DENIED', `Access denied for operation '${operationKey}'.`);
    }

    const requirements = await resolveScopeRequirements(op, operationKey, input, policy, provider, user);
    if ('Failure' in requirements) {
        return requirements.Failure;
    }

    for (const req of requirements.Requirements) {
        for (const resourceId of req.ResourceIds) {
            try {
                await scopeAuthorizer({
                    ApiKeyHash: options.apiKeyHash,
                    ScopePath: req.Scope,
                    ResourceId: resourceId,
                    User: user,
                    Channel: channel,
                    Endpoint: options.Endpoint,
                    HttpMethod: options.HttpMethod,
                    ClientIp: options.clientIp,
                    UserAgent: options.UserAgent,
                });
            } catch (err) {
                LogError(
                    `[RemoteOperationDispatch] API key scope check denied for '${operationKey}' ` +
                    `(scope='${req.Scope}', resource='${resourceId}'): ${err instanceof Error ? err.message : String(err)}`,
                );
                // Return an opaque denial message so internal scope names/resource rules are not leaked to callers.
                return failResult<TOutput>('SCOPE_DENIED', `Access denied for operation '${operationKey}'.`);
            }
        }
    }

    return undefined;
}

/** Collects effective `(Scope, ResourceIds)` pairs, failing closed to `remoteop:execute` when unset. */
async function resolveScopeRequirements<TInput, TOutput>(
    op: BaseRemotableOperation<TInput, TOutput>,
    operationKey: string,
    input: TInput,
    policy: EffectiveRemoteOpPolicy,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<{ Requirements: RemoteOpScopeRequirement[] } | { Failure: RemoteOpResult<TOutput> }> {
    const overridesGetRequiredScopes =
        op.GetRequiredScopes !== BaseRemotableOperation.prototype.GetRequiredScopes;
    const overridesGetScopeIds =
        op.GetScopeResourceIds !== BaseRemotableOperation.prototype.GetScopeResourceIds;

    const collected: RemoteOpScopeRequirement[] = [];

    if (overridesGetRequiredScopes) {
        const customReqs = await op.GetRequiredScopes(input, { provider, user });
        for (const req of customReqs) {
            const cleanedIds = req.ResourceIds.map((id) => id.trim()).filter((id) => id.length > 0);
            if (cleanedIds.length === 0) {
                return {
                    Failure: failResult<TOutput>(
                        'INVALID_INPUT',
                        `Operation '${operationKey}' requires at least one valid target resource identifier.`,
                    ),
                };
            }
            collected.push({ Scope: req.Scope.trim(), ResourceIds: cleanedIds });
        }
    } else if (policy.RequiredScopes.length > 0) {
        const declaredIds = (await op.GetScopeResourceIds(input, { provider, user }))
            .map((id) => id.trim())
            .filter((id) => id.length > 0);
        if (overridesGetScopeIds && declaredIds.length === 0) {
            return {
                Failure: failResult<TOutput>(
                    'INVALID_INPUT',
                    `Operation '${operationKey}' requires at least one valid target resource identifier.`,
                ),
            };
        }
        const targets = declaredIds.length > 0 ? declaredIds : [operationKey];
        for (const scope of policy.RequiredScopes) {
            collected.push({ Scope: scope, ResourceIds: targets });
        }
    }

    // Fail-closed: an API key calling an unscoped operation must hold `remoteop:execute` (or `full_access`).
    if (collected.length === 0) {
        collected.push({ Scope: DEFAULT_FALLBACK_API_KEY_SCOPE, ResourceIds: [operationKey] });
    }

    return { Requirements: collected };
}

/** Enforces central `MJ: Authorizations` (`AuthorizationID`) via `AuthorizationEvaluator`. */
function enforceAuthorizationIdGate<TOutput>(
    operationKey: string,
    policy: EffectiveRemoteOpPolicy,
    options: RemoteOpInvokeOptions,
    channel: RemoteOpChannel,
    user: UserInfo,
    provider: IMetadataProvider,
): RemoteOpResult<TOutput> | undefined {
    if (!policy.AuthorizationID) {
        return undefined;
    }
    if (isAuthorizedSystemPrincipal(options, user, channel)) {
        return undefined;
    }
    const authInfo = provider.Authorizations?.find((a) => UUIDsEqual(a.ID, policy.AuthorizationID!));
    if (!authInfo) {
        LogError(
            `[RemoteOperationDispatch] Refusing '${operationKey}': configured AuthorizationID ` +
            `'${policy.AuthorizationID}' was not found in provider metadata.`,
        );
        return failResult<TOutput>('FORBIDDEN', `Not authorized to run operation '${operationKey}'`);
    }
    const evaluator = new AuthorizationEvaluator();
    if (!evaluator.UserCanExecuteWithAncestors(authInfo, user, provider.Authorizations)) {
        return failResult<TOutput>('FORBIDDEN', `Not authorized to run operation '${operationKey}'`);
    }
    return undefined;
}

/** Enforces `MaxCallsPerMinute` using the registered (or fallback in-memory) rate limiter, scoped per provider. */
async function enforceRateLimitGate<TOutput>(
    operationKey: string,
    policy: EffectiveRemoteOpPolicy,
    options: RemoteOpInvokeOptions,
    user: UserInfo,
    providerScopeKey: string,
): Promise<RemoteOpResult<TOutput> | undefined> {
    if (!policy.MaxCallsPerMinute) {
        return undefined;
    }
    const actorKey = user.ID || options.apiKeyHash || options.clientIp || 'anonymous';
    const bucketKey = `remoteop:${providerScopeKey}:${operationKey.trim().toLowerCase()}:${actorKey}`;
    const decision = await RemoteOperationGovernanceRegistry.Instance.GetRateLimiter().CheckAndConsume(
        bucketKey,
        policy.MaxCallsPerMinute,
        REMOTE_OP_RATE_LIMIT_WINDOW_MS,
    );
    if (!decision.Allowed) {
        const retryMsg = decision.RetryAfterSeconds ? ` Retry after ${decision.RetryAfterSeconds}s.` : '';
        return failResult<TOutput>(
            REMOTE_OP_RESULT_CODES.RATE_LIMIT_EXCEEDED,
            `Rate limit exceeded for operation '${operationKey}'.${retryMsg}`,
        );
    }
    return undefined;
}

/**
 * Runs `workPromise` bounded by `timeoutMs`, aborting `controller` and returning `TIMEOUT` on expiry.
 * Note: callers tie concurrency-slot release to `workPromise.finally(...)` rather than this function's
 * return so a slow handler that ignores cancellation cannot release capacity prematurely.
 */
async function raceWorkWithTimeout<TOutput>(
    operationKey: string,
    timeoutMs: number | undefined,
    controller: AbortController | undefined,
    workPromise: Promise<RemoteOpResult<TOutput>>,
): Promise<RemoteOpResult<TOutput>> {
    if (!timeoutMs || timeoutMs <= 0) {
        return workPromise;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<RemoteOpResult<TOutput>>((resolve) => {
        timer = setTimeout(() => {
            controller?.abort(new Error(`Operation '${operationKey}' timed out after ${timeoutMs}ms`));
            resolve(
                failResult<TOutput>(
                    REMOTE_OP_RESULT_CODES.TIMEOUT,
                    `Operation '${operationKey}' exceeded timeout of ${timeoutMs}ms.`,
                ),
            );
        }, timeoutMs);
    });
    try {
        return await Promise.race([workPromise, timeoutPromise]);
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}

/** Emits a central audit event when the operation's `DefaultAuditLevel` requires it. */
async function emitAuditIfRequired(
    policy: EffectiveRemoteOpPolicy,
    operationKey: string,
    channel: RemoteOpChannel,
    principalClass: RemoteOpPrincipalClass,
    user: UserInfo | undefined,
    options: RemoteOpInvokeOptions,
    result: RemoteOpResult<unknown>,
    startedAtMs: number,
    provider: IMetadataProvider,
): Promise<void> {
    if (policy.DefaultAuditLevel === 'None') {
        return;
    }
    if (policy.DefaultAuditLevel === 'Errors' && result.Success) {
        return;
    }
    await RemoteOperationGovernanceRegistry.Instance.EmitAuditEvent(
        {
            OperationKey: operationKey,
            Channel: channel,
            PrincipalClass: principalClass,
            UserID: user?.ID || undefined,
            Success: result.Success,
            ResultCode: result.ResultCode ?? (result.Success ? 'SUCCESS' : 'ERROR'),
            ErrorMessage: result.ErrorMessage,
            DurationMs: Math.max(0, Date.now() - startedAtMs),
            ClientIp: options?.clientIp,
            SessionId: options?.sessionId,
            ApiKeyHash: options?.apiKeyHash,
            Endpoint: options?.Endpoint,
            HttpMethod: options?.HttpMethod,
        },
        provider,
    );
}

/**
 * Resolves a Remote Operation by key from the ClassFactory, enforces the full dispatch-layer
 * governance pipeline keyed by `Channel`, and executes it in-process via
 * {@link BaseRemotableOperation.ExecuteServer}. Never throws for logical or policy failures.
 *
 * @param operationKey - The stable registry key of the operation (e.g. `RecordProcess.GetRunStatus`).
 * @param input - The operation's typed input payload.
 * @param options - Invocation options (channel, acting user, auth method, progress callback, etc.).
 * @param provider - The provider to hand to the operation for data access.
 * @param fallbackUser - User to use when `options.user` is absent (typically the provider's `CurrentUser`).
 * @returns The operation result.
 */
export async function DispatchRemoteOperationInProcess<TInput = unknown, TOutput = unknown>(
    operationKey: string,
    input: TInput,
    options: RemoteOpInvokeOptions,
    provider: IMetadataProvider,
    fallbackUser?: UserInfo,
): Promise<RemoteOpResult<TOutput>> {
    const startedAtMs = Date.now();
    const channel: RemoteOpChannel = options?.Channel ?? 'InProcess';
    const isExternal = IsExternalRemoteOpChannel(channel);
    const trimmedKey = (operationKey ?? '').trim();
    if (!trimmedKey) {
        return failResult<TOutput>('INVALID_OPERATION_KEY', 'operationKey is required');
    }

    if (!IsValidRemoteOpInvokeMode(options?.mode as string | undefined)) {
        return failResult<TOutput>('INVALID_INVOKE_MODE', `Invalid invokeMode '${String(options?.mode)}'`);
    }
    const normalizedMode = NormalizeRemoteOpInvokeMode(options?.mode as string | undefined);
    const normalizedOptions: RemoteOpInvokeOptions =
        normalizedMode !== options?.mode ? { ...options, mode: normalizedMode } : options;

    let opKey = trimmedKey;
    const rawUser = options?.user ?? fallbackUser;
    const principalClass = ResolveRemoteOpPrincipalClass(normalizedOptions, rawUser);

    // Fallback policy used if operation construction, provider key extraction, or metadata lookup throws.
    let policy: EffectiveRemoteOpPolicy = ComputeEffectiveRemoteOpPolicy(
        { OperationKey: trimmedKey, DefaultAuditLevel: 'Errors' },
        undefined,
    );
    let auditUser: UserInfo | undefined = rawUser;

    const finalize = async (result: RemoteOpResult<TOutput>, userForAudit: UserInfo | undefined): Promise<RemoteOpResult<TOutput>> => {
        await emitAuditIfRequired(policy, opKey, channel, principalClass, userForAudit, options, result, startedAtMs, provider);
        return result;
    };

    let releaseConcurrencySlot: (() => void) | null = null;
    let slotReleased = false;
    let slotBoundToWork = false;
    const releaseSlotOnce = (): void => {
        if (!slotReleased) {
            slotReleased = true;
            releaseConcurrencySlot?.();
        }
    };

    try {
        // Check for an explicit registration first — ClassFactory.CreateInstance otherwise falls back to
        // the (abstract) base class, which would mis-report an unknown key as an execution error.
        const registration = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, trimmedKey);
        const op = registration
            ? MJGlobal.Instance.ClassFactory.CreateInstance<BaseRemotableOperation<TInput, TOutput>>(BaseRemotableOperation, trimmedKey)
            : null;
        if (!op) {
            return finalize(
                failResult<TOutput>(REMOTE_OP_RESULT_CODES.UNKNOWN_OPERATION, `Remote operation '${trimmedKey}' is not registered`),
                auditUser,
            );
        }

        opKey = op.OperationKey || trimmedKey;
        const codeDecl = ExtractRemoteOpCodeDeclaration(op, opKey);
        policy = ComputeEffectiveRemoteOpPolicy(codeDecl, undefined);
        const providerScopeKey = GetProviderIsolationKey(provider);

        const metadataResolver = RemoteOperationGovernanceRegistry.Instance.GetMetadataResolver();
        const metadataRow = metadataResolver
            ? await metadataResolver.ResolveMetadata(opKey, provider, rawUser)
            : undefined;
        policy = ComputeEffectiveRemoteOpPolicy(codeDecl, metadataRow);

        // 1. Kill-switch & approval gate strictly BEFORE input/scope/resource queries.
        if (!policy.Invokable) {
            return finalize(
                failResult<TOutput>(
                    policy.UnavailableResultCode ?? REMOTE_OP_RESULT_CODES.OPERATION_UNAVAILABLE,
                    policy.UnavailableReason ?? `Operation '${opKey}' is unavailable`,
                ),
                auditUser,
            );
        }

        // 2. Channel ExposureTier ceiling, MaxInputBytes cap, and prototype-pollution sanitization.
        const channelAndInput = enforceChannelAndInputGates<TInput, TOutput>(opKey, input, options, channel, policy);
        if (channelAndInput.Failure) {
            return finalize(channelAndInput.Failure, auditUser);
        }
        const sanitizedInput = channelAndInput.SanitizedInput as TInput;

        // 3. Principal authentication, system-user, magic-link confinement, and AllowedPrincipalClasses.
        const principalCheck = enforcePrincipalGates(op, opKey, options, channel, policy, rawUser, principalClass, provider);
        if (principalCheck.Failure || !principalCheck.EffectiveUser) {
            return finalize(
                principalCheck.Failure ?? failResult<TOutput>(REMOTE_OP_RESULT_CODES.NO_USER, `No acting user available for operation '${opKey}'`),
                auditUser,
            );
        }
        const effectiveUser = principalCheck.EffectiveUser;
        auditUser = effectiveUser;

        // 4. Fail-closed API-key scope enforcement (runs strictly after IsInvokable + input hygiene).
        const scopeFailure = await enforceApiKeyScopeGate<TInput, TOutput>(
            op, opKey, sanitizedInput, options, channel, policy, provider, effectiveUser,
        );
        if (scopeFailure) {
            return finalize(scopeFailure, effectiveUser);
        }

        // 5. Central MJ: Authorizations gate (AuthorizationID).
        const authzFailure = enforceAuthorizationIdGate<TOutput>(opKey, policy, options, channel, effectiveUser, provider);
        if (authzFailure) {
            return finalize(authzFailure, effectiveUser);
        }

        // 6. Contract fingerprint verification.
        const requestedFingerprint = options?.contractFingerprint?.trim();
        const expectedFingerprint = policy.ContractFingerprint ?? op.ContractFingerprint;
        if (requestedFingerprint && expectedFingerprint && requestedFingerprint !== expectedFingerprint) {
            return finalize(
                failResult<TOutput>(
                    REMOTE_OP_RESULT_CODES.CONTRACT_MISMATCH,
                    `Contract fingerprint mismatch for operation '${opKey}' (client='${requestedFingerprint}', server='${expectedFingerprint}')`,
                ),
                effectiveUser,
            );
        }

        // 7. Distributed / fallback rate limiting (MaxCallsPerMinute), isolated per provider.
        const rateFailure = await enforceRateLimitGate<TOutput>(opKey, policy, options, effectiveUser, providerScopeKey);
        if (rateFailure) {
            return finalize(rateFailure, effectiveUser);
        }

        // 8. In-flight concurrency cap (MaxConcurrency); slot release binds to work settlement so
        //    TIMEOUT never releases capacity while the underlying execution is still running.
        if (policy.MaxConcurrency) {
            releaseConcurrencySlot = RemoteOperationGovernanceRegistry.Instance.AcquireConcurrencySlot(
                providerScopeKey,
                opKey,
                policy.MaxConcurrency,
            );
            if (!releaseConcurrencySlot) {
                return finalize(
                    failResult<TOutput>(
                        REMOTE_OP_RESULT_CODES.MAX_CONCURRENCY_EXCEEDED,
                        `Operation '${opKey}' has reached its maximum concurrency limit (${policy.MaxConcurrency}).`,
                    ),
                    effectiveUser,
                );
            }
        }

        const timeoutController = policy.TimeoutMS ? new AbortController() : undefined;
        const context: RemoteOpServerContext = {
            provider,
            user: effectiveUser,
            emitProgress: (progress) => options?.onProgress?.(progress),
            handle: options?.handle,
            requestOrigin: options?.requestOrigin,
            clientIp: options?.clientIp,
            sessionId: options?.sessionId,
            apiKeyHash: options?.apiKeyHash,
            Channel: channel,
            AuthMethod: principalClass,
            Signal: timeoutController?.signal,
        };

        const startWork = (): Promise<RemoteOpResult<TOutput>> => {
            if (op.GrantsServerWriteAuthority) {
                return ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: opKey,
                        source: 'RemotableOperation',
                        allowedEntities: op.AuthorizedWriteEntities,
                        userId: effectiveUser.ID,
                    },
                    () => op.ExecuteServer(sanitizedInput, context),
                );
            }
            // A client's own request: what it saves reads as the caller's own act (`ServerOperationScopeManager.IsInDirectClientCrud`),
            // which decides, for one, who reviewed a task-graph Human step. Correct for the client dispatchers that call this; server
            // code must not call it to act on a person's behalf, or the person would be credited with what the code did.
            return ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                op.ExecuteServer(sanitizedInput, context),
            );
        };

        const workPromise = Promise.resolve().then(startWork);
        slotBoundToWork = true;
        // Release concurrency capacity strictly when the actual work settles (even if TIMEOUT won the race).
        workPromise.then(releaseSlotOnce, releaseSlotOnce);
        // Prevent unhandled rejection warnings if work fails after TIMEOUT returned.
        workPromise.catch(() => undefined);

        const result = await raceWorkWithTimeout(opKey, policy.TimeoutMS, timeoutController, workPromise);
        return finalize(result, effectiveUser);
    } catch (err) {
        if (!slotBoundToWork) {
            releaseSlotOnce();
        }
        if (err instanceof PublicRemoteOperationError) {
            return finalize(failResult<TOutput>(err.ResultCode, err.message), auditUser);
        }
        return finalize(
            failResult<TOutput>(
                REMOTE_OP_RESULT_CODES.EXECUTION_ERROR,
                RedactRemoteOperationErrorMessage(err, isExternal),
            ),
            auditUser,
        );
    }
}

/** @deprecated Use {@link DispatchRemoteOperationInProcess}. */
export async function dispatchRemoteOperationInProcess<TInput = unknown, TOutput = unknown>(
    operationKey: string,
    input: TInput,
    options: RemoteOpInvokeOptions,
    provider: IMetadataProvider,
    fallbackUser?: UserInfo,
): Promise<RemoteOpResult<TOutput>> {
    return DispatchRemoteOperationInProcess(operationKey, input, options, provider, fallbackUser);
}
