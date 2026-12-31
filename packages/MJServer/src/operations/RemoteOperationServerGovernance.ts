/**
 * @fileoverview Wires MJServer's production governance hooks into `@memberjunction/core`'s
 * {@link RemoteOperationGovernanceRegistry}:
 *  - Per-provider `MJ: Remote Operations` metadata resolver (`RegisterRemoteOperationMetadataResolver`)
 *  - API-key scope authorizer (`AssertAPIKeyScopeForRequest`)
 *  - Distributed Redis / in-memory sliding-window rate limiter (`RedisPublicRateLimiter`)
 *  - `MJ: Audit Logs` sink (`ServerRemoteOperationAuditSink`)
 *
 * @module @memberjunction/server
 */
import {
    LogError,
    RedactRemoteOperationErrorMessage,
    RemoteOperationGovernanceRegistry,
    type IMetadataProvider,
    type IRemoteOperationAuditSink,
    type IRemoteOperationRateLimiter,
    type RemoteOpAuditEvent,
    type RemoteOpProviderIdentityResolver,
    type RemoteOpRateLimitDecision,
    type RemoteOpScopeAuthorizerParams,
} from '@memberjunction/core';
import {
    MJAuditLogEntity,
    RegisterRemoteOperationMetadataResolver,
} from '@memberjunction/core-entities';
import type { RedisLocalStorageProvider } from '@memberjunction/redis-provider';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import { AssertAPIKeyScopeForRequest } from '../auth/APIKeyRequestScope.js';
import { InMemoryPublicRateLimiter } from '../publicEdge/InMemoryPublicRateLimiter.js';
import { RedisPublicRateLimiter, type RedisEvalClient } from '../publicEdge/RedisPublicRateLimiter.js';

const REMOTE_OP_RATE_LIMIT_KEY_PREFIX = 'mj:ro:rl';
export const REMOTE_OP_AUDIT_LOG_TYPE_NAME = 'Remote Operation Execution';

let governanceInstalled = false;
let warnedMissingAuditLogType = false;
let warnedMissingSystemUser = false;

/**
 * Adapts {@link RedisPublicRateLimiter} (with automatic in-memory fallback) to the core
 * {@link IRemoteOperationRateLimiter} contract.
 */
class ServerRemoteOperationRateLimiter implements IRemoteOperationRateLimiter {
    private readonly limiter: RedisPublicRateLimiter;

    constructor(options?: { RedisProvider?: RedisLocalStorageProvider | null; RedisClient?: RedisEvalClient | null }) {
        this.limiter = new RedisPublicRateLimiter({
            RedisProvider: options?.RedisProvider ?? null,
            Client: options?.RedisClient ?? null,
            FallbackLimiter: new InMemoryPublicRateLimiter(),
            KeyPrefix: REMOTE_OP_RATE_LIMIT_KEY_PREFIX,
        });
    }

    public async CheckAndConsume(
        bucketKey: string,
        maxRequests: number,
        windowMs: number,
    ): Promise<RemoteOpRateLimitDecision> {
        const decision = await this.limiter.CheckAndConsume(bucketKey, {
            MaxRequests: maxRequests,
            WindowMs: windowMs,
        });
        return {
            Allowed: decision.Allowed,
            RetryAfterSeconds: decision.RetryAfterSeconds,
        };
    }
}

/**
 * Best-effort audit sink recording Remote Operation governance events in `MJ: Audit Logs`
 * under the dedicated `Remote Operation Execution` audit log type without ever storing
 * secrets, tokens, or raw untrusted payloads.
 */
class ServerRemoteOperationAuditSink implements IRemoteOperationAuditSink {
    public async RecordAuditEvent(entry: RemoteOpAuditEvent, provider: IMetadataProvider): Promise<void> {
        try {
            const systemUser = UserCache.Instance.GetSystemUser();
            if (!systemUser) {
                if (!warnedMissingSystemUser) {
                    warnedMissingSystemUser = true;
                    LogError(
                        `RemoteOperationServerGovernance: system user is unavailable in UserCache; skipping audit record for '${entry.OperationKey}'.`,
                    );
                }
                return;
            }
            const auditLogType = (provider.AuditLogTypes ?? []).find(
                (t) => t.Name?.trim().toLowerCase() === REMOTE_OP_AUDIT_LOG_TYPE_NAME.toLowerCase(),
            );
            if (!auditLogType) {
                if (!warnedMissingAuditLogType) {
                    warnedMissingAuditLogType = true;
                    LogError(
                        `RemoteOperationServerGovernance: audit log type '${REMOTE_OP_AUDIT_LOG_TYPE_NAME}' is not seeded in MJ: Audit Log Types; skipping audit record to avoid misclassification.`,
                    );
                }
                return;
            }

            const log = await provider.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', systemUser);
            log.NewRecord();
            log.AuditLogTypeID = auditLogType.ID;
            log.UserID = entry.UserID || systemUser.ID;
            log.Status = entry.Success ? 'Success' : 'Failed';
            log.Description = `RemoteOperation ${entry.OperationKey} [${entry.Channel}/${entry.PrincipalClass}] -> ${entry.ResultCode}`;
            log.Details = JSON.stringify({
                OperationKey: entry.OperationKey,
                Channel: entry.Channel,
                PrincipalClass: entry.PrincipalClass,
                Success: entry.Success,
                ResultCode: entry.ResultCode,
                DurationMs: entry.DurationMs,
                ClientIp: entry.ClientIp ?? null,
                ErrorMessage: entry.ErrorMessage ?? null,
            });
            const saved = await log.Save();
            if (!saved) {
                const rawMsg = log.LatestResult?.Message || log.LatestResult?.CompleteMessage || 'Unknown save failure';
                LogError(
                    `RemoteOperationServerGovernance: MJ: Audit Logs Save() failed for '${entry.OperationKey}': ${RedactRemoteOperationErrorMessage(rawMsg, false)}`,
                );
            }
        } catch (err) {
            LogError(
                `RemoteOperationServerGovernance: failed to write audit log for '${entry.OperationKey}': ${
                    RedactRemoteOperationErrorMessage(err, false)
                }`,
            );
        }
    }
}

/**
 * Installs MJServer's governance hooks into {@link RemoteOperationGovernanceRegistry}.
 * Safe to invoke multiple times: even after initial installation, passing a `RedisProvider`
 * or `RedisClient` upgrades the active rate limiter to Redis-backed sliding windows without
 * requiring `ForceReinstall`.
 */
export function InstallRemoteOperationServerGovernance(options?: {
    ForceReinstall?: boolean;
    RedisProvider?: RedisLocalStorageProvider | null;
    RedisClient?: RedisEvalClient | null;
    ProviderIdentityResolver?: RemoteOpProviderIdentityResolver | null;
}): void {
    const registry = RemoteOperationGovernanceRegistry.Instance;
    const hasRedisUpgrade = Boolean(options?.RedisProvider || options?.RedisClient);
    const hasIdentityResolver = options?.ProviderIdentityResolver !== undefined;

    if (governanceInstalled && !options?.ForceReinstall) {
        if (hasRedisUpgrade) {
            registry.RegisterRateLimiter(
                new ServerRemoteOperationRateLimiter({
                    RedisProvider: options?.RedisProvider ?? null,
                    RedisClient: options?.RedisClient ?? null,
                }),
            );
        }
        if (hasIdentityResolver) {
            registry.RegisterProviderIdentityResolver(options?.ProviderIdentityResolver ?? null);
        }
        return;
    }

    if (options?.ForceReinstall || !registry.GetMetadataResolver()) {
        RegisterRemoteOperationMetadataResolver();
    }

    if (options?.ForceReinstall || !registry.GetScopeAuthorizer()) {
        registry.RegisterScopeAuthorizer(async (params: RemoteOpScopeAuthorizerParams): Promise<void> => {
            await AssertAPIKeyScopeForRequest(
                params.ApiKeyHash,
                params.ScopePath,
                params.ResourceId,
                params.User,
                {
                    endpoint: params.Endpoint ?? '/remote-op',
                    method: params.HttpMethod ?? 'POST',
                    ipAddress: params.ClientIp ?? null,
                    userAgent: params.UserAgent ?? null,
                },
            );
        });
    }

    if (options?.ForceReinstall || hasRedisUpgrade) {
        registry.RegisterRateLimiter(
            new ServerRemoteOperationRateLimiter({
                RedisProvider: options?.RedisProvider ?? null,
                RedisClient: options?.RedisClient ?? null,
            }),
        );
    }

    if (options?.ForceReinstall || !registry.GetAuditSink()) {
        registry.RegisterAuditSink(new ServerRemoteOperationAuditSink());
    }

    if (options?.ForceReinstall || hasIdentityResolver) {
        registry.RegisterProviderIdentityResolver(options?.ProviderIdentityResolver ?? null);
    }

    governanceInstalled = true;
}

/** Test-only helper to reset the one-time missing-audit-log-type warning flag. */
export function ResetRemoteOperationServerGovernanceStateForTests(): void {
    governanceInstalled = false;
    warnedMissingAuditLogType = false;
    warnedMissingSystemUser = false;
}
