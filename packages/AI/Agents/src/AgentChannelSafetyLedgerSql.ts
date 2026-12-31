/**
 * @fileoverview Dual-engine (SQL Server & PostgreSQL) atomic ledger increment/reservation
 * helper for `MJ: AI Agent Channel Rate Ledgers`.
 *
 * @module @memberjunction/ai-agents
 */
import type { UserInfo } from '@memberjunction/core';
import type { ChannelRateBucketType } from './AgentChannelSafetyGuard';

/** Optional low-level SQL & transaction capability exposed by server database providers. */
export interface AtomicSqlCapableProvider {
    ExecuteSQL?: <T = Record<string, unknown>>(
        sql: string,
        params?: unknown[],
        options?: unknown,
        contextUser?: UserInfo
    ) => Promise<T[]>;
    PlatformKey?: string;
    CoreSchema?: string;
    BeginTransaction?: () => Promise<void>;
    CommitTransaction?: () => Promise<void>;
    RollbackTransaction?: () => Promise<void>;
}

/** Bounded retry ceiling for concurrent unique-key collisions during SQL Server/PostgreSQL atomic ledger upserts. */
const MAX_SQL_RETRIES = 6;

export function IsUniqueConstraintMessage(msg: string | null | undefined): boolean {
    if (!msg) return false;
    const lower = msg.toLowerCase();
    return (
        lower.includes('duplicate key') ||
        lower.includes('cannot insert duplicate') ||
        lower.includes('unique key') ||
        lower.includes('unique constraint') ||
        lower.includes('unique index') ||
        /\b(?:error|code|number|msg|sqlstate)\s*[:=#]?\s*(?:2601|2627|23505)\b/i.test(msg) ||
        lower.includes('uq_aiagentchannelrateledger_scope')
    );
}

export async function ExecuteAtomicChannelLedgerSqlIncrement(
        sqlProvider: AtomicSqlCapableProvider,
        params: {
            contextUser: UserInfo;
            agentId: string;
            ownerUserId: string;
            channelKey: string;
            bucketType: ChannelRateBucketType;
            bucketKey: string;
            windowStart: Date;
            windowEnd: Date;
            eventDelta: number;
            spendDelta: number;
            maxEventCap?: number;
        }
    ): Promise<{ Ok: boolean; CapExceeded?: boolean; Error?: string }> {
        const schema = sqlProvider.CoreSchema ?? '__mj';
        const isPg = (sqlProvider.PlatformKey ?? '').toLowerCase() === 'postgresql';
        const winStartIso = params.windowStart.toISOString();
        const winEndIso = params.windowEnd.toISOString();

        if (params.maxEventCap !== undefined && params.eventDelta > params.maxEventCap) {
            return { Ok: false, CapExceeded: true };
        }

        for (let attempt = 0; attempt < MAX_SQL_RETRIES; attempt++) {
            try {
                if (isPg) {
                    if (params.maxEventCap !== undefined) {
                        const rows = await sqlProvider.ExecuteSQL!<{ EventCount: number }>(
                            `INSERT INTO "${schema}"."AIAgentChannelRateLedger"
                                ("AgentID", "OwnerUserID", "ChannelKey", "BucketType", "BucketKey", "WindowStart", "WindowEnd", "EventCount", "SpendUSD")
                             VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8::int, $9::numeric)
                             ON CONFLICT ("AgentID", "OwnerUserID", "ChannelKey", "BucketType", "BucketKey", "WindowStart")
                             DO UPDATE SET
                                "EventCount" = "${schema}"."AIAgentChannelRateLedger"."EventCount" + EXCLUDED."EventCount",
                                "SpendUSD" = "${schema}"."AIAgentChannelRateLedger"."SpendUSD" + EXCLUDED."SpendUSD",
                                "__mj_UpdatedAt" = NOW()
                             WHERE "${schema}"."AIAgentChannelRateLedger"."EventCount" + EXCLUDED."EventCount" <= $10::int
                             RETURNING "EventCount"`,
                            [
                                params.agentId,
                                params.ownerUserId,
                                params.channelKey,
                                params.bucketType,
                                params.bucketKey,
                                winStartIso,
                                winEndIso,
                                params.eventDelta,
                                params.spendDelta,
                                params.maxEventCap,
                            ],
                            undefined,
                            params.contextUser
                        );
                        if (!rows || rows.length === 0) {
                            return { Ok: false, CapExceeded: true };
                        }
                        if (params.eventDelta > params.maxEventCap) {
                            return { Ok: false, CapExceeded: true };
                        }
                        return { Ok: true };
                    }
                    await sqlProvider.ExecuteSQL!(
                        `INSERT INTO "${schema}"."AIAgentChannelRateLedger"
                            ("AgentID", "OwnerUserID", "ChannelKey", "BucketType", "BucketKey", "WindowStart", "WindowEnd", "EventCount", "SpendUSD")
                         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8::int, $9::numeric)
                         ON CONFLICT ("AgentID", "OwnerUserID", "ChannelKey", "BucketType", "BucketKey", "WindowStart")
                         DO UPDATE SET
                            "EventCount" = "${schema}"."AIAgentChannelRateLedger"."EventCount" + EXCLUDED."EventCount",
                            "SpendUSD" = "${schema}"."AIAgentChannelRateLedger"."SpendUSD" + EXCLUDED."SpendUSD",
                            "__mj_UpdatedAt" = NOW()`,
                        [
                            params.agentId,
                            params.ownerUserId,
                            params.channelKey,
                            params.bucketType,
                            params.bucketKey,
                            winStartIso,
                            winEndIso,
                            params.eventDelta,
                            params.spendDelta,
                        ],
                        undefined,
                        params.contextUser
                    );
                    return { Ok: true };
                }

                // SQL Server: atomic UPDATE with OUTPUT first; on 0 rows updated, check cap or INSERT with unique-key retry.
                const capClause = params.maxEventCap !== undefined ? ` AND [EventCount] + @p6 <= @p8` : '';
                const sqlParams: unknown[] = [
                    params.agentId,
                    params.ownerUserId,
                    params.channelKey,
                    params.bucketType,
                    params.bucketKey,
                    winStartIso,
                    params.eventDelta,
                    params.spendDelta,
                ];
                if (params.maxEventCap !== undefined) {
                    sqlParams.push(params.maxEventCap);
                }
                const updated = await sqlProvider.ExecuteSQL!<{ EventCount: number }>(
                    `DECLARE @out TABLE ([EventCount] INT);
                     UPDATE [${schema}].[AIAgentChannelRateLedger] WITH (UPDLOCK, HOLDLOCK)
                     SET [EventCount] = [EventCount] + @p6,
                         [SpendUSD] = [SpendUSD] + @p7,
                         [__mj_UpdatedAt] = GETUTCDATE()
                     OUTPUT INSERTED.[EventCount] INTO @out
                     WHERE [AgentID] = @p0 AND [OwnerUserID] = @p1 AND [ChannelKey] = @p2
                       AND [BucketType] = @p3 AND [BucketKey] = @p4 AND [WindowStart] = @p5${capClause};
                     SELECT [EventCount] FROM @out;`,
                    sqlParams,
                    undefined,
                    params.contextUser
                );
                if (updated && updated.length > 0) {
                    return { Ok: true };
                }
                if (params.maxEventCap !== undefined && params.eventDelta > params.maxEventCap) {
                    return { Ok: false, CapExceeded: true };
                }
                // Check whether row already exists (meaning capClause rejected it) vs missing row.
                if (params.maxEventCap !== undefined) {
                    const existing = await sqlProvider.ExecuteSQL!<{ EventCount: number }>(
                        `SELECT [EventCount] FROM [${schema}].[AIAgentChannelRateLedger]
                         WHERE [AgentID] = @p0 AND [OwnerUserID] = @p1 AND [ChannelKey] = @p2
                           AND [BucketType] = @p3 AND [BucketKey] = @p4 AND [WindowStart] = @p5`,
                        sqlParams.slice(0, 6),
                        undefined,
                        params.contextUser
                    );
                    if (existing && existing.length > 0) {
                        return { Ok: false, CapExceeded: true };
                    }
                }
                await sqlProvider.ExecuteSQL!(
                    `INSERT INTO [${schema}].[AIAgentChannelRateLedger]
                        ([AgentID], [OwnerUserID], [ChannelKey], [BucketType], [BucketKey], [WindowStart], [WindowEnd], [EventCount], [SpendUSD])
                     VALUES (@p0, @p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8)`,
                    [
                        params.agentId,
                        params.ownerUserId,
                        params.channelKey,
                        params.bucketType,
                        params.bucketKey,
                        winStartIso,
                        winEndIso,
                        params.eventDelta,
                        params.spendDelta,
                    ],
                    undefined,
                    params.contextUser
                );
                return { Ok: true };
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                if (IsUniqueConstraintMessage(msg) && attempt < MAX_SQL_RETRIES - 1) {
                    continue;
                }
                return { Ok: false, Error: msg };
            }
        }
        return { Ok: false, Error: `Exceeded atomic SQL retry limit (${MAX_SQL_RETRIES})` };
    }
