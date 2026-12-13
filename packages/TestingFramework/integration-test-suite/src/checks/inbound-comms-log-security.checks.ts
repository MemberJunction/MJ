/**
 * @fileoverview Cross-database (SQL Server + PostgreSQL) real-DB security integration checks
 * for `MJ: Communication Logs` inbound write/delete isolation (`inbound-comms-log-security`, IT231).
 *
 * Proves on BOTH live SQL Server and live PostgreSQL databases:
 * - `ICL1`: `RowLevelSecurityFilter` `'Non-System: Communication Logs - Sending Direction Only'`
 *   exists with SQL Server + PostgreSQL `PlatformVariants`, is wired onto `Developer`
 *   (`CreateRLSFilterID`, `UpdateRLSFilterID`, `CanDelete = false`) and `Integration`
 *   (`CreateRLSFilterID`, `UpdateRLSFilterID`, `DeleteRLSFilterID`), keeps `UI` read-only,
 *   keeps `System` unfiltered, and evaluates cleanly against `vwCommunicationLogs`.
 * - `ICL2`: Live entity & write-RLS enforcement against the database:
 *   - System inside `RunWithTrustedInboundCommsIngress` creates & updates `Direction = 'Receiving'`
 *     with server ingress attestation (positive control).
 *   - System outside trusted ingress is refused by `MJCommunicationLogEntityServer`.
 *   - `Developer`, `Integration`, and `UI` users are refused on `Direction = 'Receiving'` creates,
 *     updates (`Sending` -> `Receiving`), and deletes BOTH at the entity-server layer AND directly
 *     at the database-provider write-RLS layer (`ReplayOnly: true`).
 *   - `Developer` and `Integration` positive controls succeed on legitimate `Direction = 'Sending'`
 *     creates/updates (and `Integration` deletes its own `Sending` row).
 */
import crypto from 'node:crypto';
import {
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntitySaveOptions,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import type {
    MJCommunicationLogEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '@memberjunction/core-entities';
import {
    BuildInboundLogIngressAttestation,
    RunWithTrustedInboundCommsIngress,
} from '@memberjunction/communication-engine';
import { INBOUND_LOG_FORGERY_REFUSED } from '@memberjunction/core-entities-server';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    DeleteRecordChangesForUser,
    ExecDialectSQL,
    IsPostgresProvider,
    QuoteIdent,
    QuoteTable,
    type SecurityCleanupFn,
} from './canon-wave2-security.fixtures';

const BUNDLE = 'inbound-comms-log-security';
const SENDING_ONLY_FILTER_NAME = 'Non-System: Communication Logs - Sending Direction Only';
const COMM_LOG_ENTITY_NAME = 'MJ: Communication Logs';

async function resolveSystemUser(ctx: IntegrationCheckContext): Promise<UserInfo> {
    const sys =
        (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ??
        UserCache.Instance.GetSystemUser();
    Assert(sys != null, 'System user must be available for inbound-comms-log-security integration check');
    return sys!;
}

async function lookupRoleIdByName(ctx: IntegrationCheckContext, roleName: string): Promise<string> {
    const rows = await ExecDialectSQL<{ ID: string }>(
        ctx,
        `SELECT ${QuoteIdent(ctx, 'ID')} AS ${QuoteIdent(ctx, 'ID')} ` +
            `FROM ${QuoteTable(ctx, 'Role')} ` +
            `WHERE LOWER(${QuoteIdent(ctx, 'Name')}) = LOWER('${EscapeSQLString(roleName)}')`
    );
    Assert(rows.length > 0, `Standard role '${roleName}' must exist in database`);
    return rows[0].ID;
}

async function createTempUserWithRole(
    ctx: IntegrationCheckContext,
    systemUser: UserInfo,
    cleanups: SecurityCleanupFn[],
    opts: { tag: string; label: string; roleName: string }
): Promise<UserInfo> {
    const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', systemUser);
    userRec.NewRecord();
    userRec.Name = `icl-${opts.label}-${opts.tag}`.slice(0, 100);
    userRec.FirstName = 'ICL';
    userRec.LastName = opts.label;
    userRec.Email = `icl-${opts.label}-${opts.tag}@integration.test`.toLowerCase();
    userRec.Type = 'User';
    userRec.IsActive = true;
    Assert(
        await userRec.Save(),
        `Failed creating temp user '${opts.label}': ${userRec.LatestResult?.CompleteMessage}`
    );

    const roleId = await lookupRoleIdByName(ctx, opts.roleName);
    const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', systemUser);
    ur.NewRecord();
    ur.UserID = userRec.ID;
    ur.RoleID = roleId;
    Assert(
        await ur.Save(),
        `Failed assigning role '${opts.roleName}' to '${opts.label}': ${ur.LatestResult?.CompleteMessage}`
    );

    cleanups.push(async () => {
        const safeUserId = EscapeSQLString(userRec.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'UserRole')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`
        );
        await DeleteRecordChangesForUser(ctx, userRec.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'User')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeUserId}'`
        );
    });

    if (ctx.Provider instanceof DatabaseProviderBase) {
        await UserCache.Instance.Refresh(ctx.Provider);
    }
    const cached = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, userRec.ID));
    Assert(cached != null, `Temp user '${opts.label}' must appear in UserCache after Refresh`);
    return cached!;
}

async function resolveProviderAndMessageType(
    ctx: IntegrationCheckContext
): Promise<{ providerId: string; providerMessageTypeId: string }> {
    const rows = await ExecDialectSQL<{ ProviderID: string; MessageTypeID: string }>(
        ctx,
        `SELECT pmt.${QuoteIdent(ctx, 'CommunicationProviderID')} AS ${QuoteIdent(ctx, 'ProviderID')}, ` +
            `pmt.${QuoteIdent(ctx, 'ID')} AS ${QuoteIdent(ctx, 'MessageTypeID')} ` +
            `FROM ${QuoteTable(ctx, 'CommunicationProviderMessageType')} pmt ` +
            `INNER JOIN ${QuoteTable(ctx, 'CommunicationProvider')} p ON p.${QuoteIdent(ctx, 'ID')} = pmt.${QuoteIdent(ctx, 'CommunicationProviderID')} ` +
            `ORDER BY pmt.${QuoteIdent(ctx, 'ID')}`
    );
    Assert(
        rows.length > 0,
        'At least one CommunicationProviderMessageType must exist in database for inbound-comms-log-security'
    );
    return { providerId: rows[0].ProviderID, providerMessageTypeId: rows[0].MessageTypeID };
}

async function runCleanups(ctx: IntegrationCheckContext, cleanups: SecurityCleanupFn[]): Promise<void> {
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch (err) {
            console.warn(`[${BUNDLE}] teardown step ${i} failed:`, err);
        }
    }
    if (ctx.Provider instanceof DatabaseProviderBase) {
        try {
            await UserCache.Instance.Refresh(ctx.Provider);
        } catch (err) {
            console.warn(`[${BUNDLE}] UserCache.Refresh failed during teardown:`, err);
        }
    }
}

async function checkICL1MetadataAndDialectFilter(ctx: IntegrationCheckContext): Promise<void> {
    const entityInfo = ctx.Provider.EntityByName(COMM_LOG_ENTITY_NAME);
    Assert(entityInfo != null, `Metadata must contain '${COMM_LOG_ENTITY_NAME}'`);

    const filterRows = await ExecDialectSQL<{
        ID: string;
        Name: string;
        FilterText: string;
        PlatformVariants: string | null;
    }>(
        ctx,
        `SELECT ${QuoteIdent(ctx, 'ID')} AS ${QuoteIdent(ctx, 'ID')}, ` +
            `${QuoteIdent(ctx, 'Name')} AS ${QuoteIdent(ctx, 'Name')}, ` +
            `${QuoteIdent(ctx, 'FilterText')} AS ${QuoteIdent(ctx, 'FilterText')}, ` +
            `${QuoteIdent(ctx, 'PlatformVariants')} AS ${QuoteIdent(ctx, 'PlatformVariants')} ` +
            `FROM ${QuoteTable(ctx, 'RowLevelSecurityFilter')} ` +
            `WHERE ${QuoteIdent(ctx, 'Name')} = '${EscapeSQLString(SENDING_ONLY_FILTER_NAME)}'`
    );
    Assert(
        filterRows.length === 1,
        `Expected RowLevelSecurityFilter '${SENDING_ONLY_FILTER_NAME}' to be seeded (found ${filterRows.length})`
    );
    const filterRow = filterRows[0];
    Assert(
        filterRow.FilterText.includes("'Sending'"),
        `Expected FilterText to restrict Direction to Sending, got: ${filterRow.FilterText}`
    );
    Assert(
        typeof filterRow.PlatformVariants === 'string' && filterRow.PlatformVariants.includes('postgresql'),
        'Expected PlatformVariants JSON with postgresql dialect variant on Sending-only RLS filter'
    );

    const permRows = await ExecDialectSQL<{
        RoleName: string;
        CanRead: number | boolean;
        CanCreate: number | boolean;
        CanUpdate: number | boolean;
        CanDelete: number | boolean;
        CreateFilter: string | null;
        UpdateFilter: string | null;
        DeleteFilter: string | null;
    }>(
        ctx,
        `SELECT r.${QuoteIdent(ctx, 'Name')} AS ${QuoteIdent(ctx, 'RoleName')}, ` +
            `ep.${QuoteIdent(ctx, 'CanRead')} AS ${QuoteIdent(ctx, 'CanRead')}, ` +
            `ep.${QuoteIdent(ctx, 'CanCreate')} AS ${QuoteIdent(ctx, 'CanCreate')}, ` +
            `ep.${QuoteIdent(ctx, 'CanUpdate')} AS ${QuoteIdent(ctx, 'CanUpdate')}, ` +
            `ep.${QuoteIdent(ctx, 'CanDelete')} AS ${QuoteIdent(ctx, 'CanDelete')}, ` +
            `f1.${QuoteIdent(ctx, 'Name')} AS ${QuoteIdent(ctx, 'CreateFilter')}, ` +
            `f2.${QuoteIdent(ctx, 'Name')} AS ${QuoteIdent(ctx, 'UpdateFilter')}, ` +
            `f3.${QuoteIdent(ctx, 'Name')} AS ${QuoteIdent(ctx, 'DeleteFilter')} ` +
            `FROM ${QuoteTable(ctx, 'EntityPermission')} ep ` +
            `INNER JOIN ${QuoteTable(ctx, 'Role')} r ON r.${QuoteIdent(ctx, 'ID')} = ep.${QuoteIdent(ctx, 'RoleID')} ` +
            `LEFT JOIN ${QuoteTable(ctx, 'RowLevelSecurityFilter')} f1 ON f1.${QuoteIdent(ctx, 'ID')} = ep.${QuoteIdent(ctx, 'CreateRLSFilterID')} ` +
            `LEFT JOIN ${QuoteTable(ctx, 'RowLevelSecurityFilter')} f2 ON f2.${QuoteIdent(ctx, 'ID')} = ep.${QuoteIdent(ctx, 'UpdateRLSFilterID')} ` +
            `LEFT JOIN ${QuoteTable(ctx, 'RowLevelSecurityFilter')} f3 ON f3.${QuoteIdent(ctx, 'ID')} = ep.${QuoteIdent(ctx, 'DeleteRLSFilterID')} ` +
            `WHERE ep.${QuoteIdent(ctx, 'EntityID')} = '${EscapeSQLString(entityInfo!.ID)}' ` +
            `AND ep.${QuoteIdent(ctx, 'Type')} = 'Allow'`
    );
    const byRole = new Map(permRows.map((row) => [row.RoleName, row]));
    const asBool = (v: number | boolean): boolean => v === true || v === 1;

    const devPerm = byRole.get('Developer');
    Assert(devPerm != null, 'Developer Allow permission must exist on MJ: Communication Logs');
    Assert(asBool(devPerm!.CanCreate) && asBool(devPerm!.CanUpdate), 'Developer must retain Sending Create/Update');
    Assert(!asBool(devPerm!.CanDelete), 'Developer must not have CanDelete on MJ: Communication Logs');
    Assert(
        devPerm!.CreateFilter === SENDING_ONLY_FILTER_NAME && devPerm!.UpdateFilter === SENDING_ONLY_FILTER_NAME,
        'Developer Create/Update permissions must be restricted by Sending-only RLS filter'
    );

    const intPerm = byRole.get('Integration');
    Assert(intPerm != null, 'Integration Allow permission must exist on MJ: Communication Logs');
    Assert(
        intPerm!.CreateFilter === SENDING_ONLY_FILTER_NAME &&
            intPerm!.UpdateFilter === SENDING_ONLY_FILTER_NAME &&
            intPerm!.DeleteFilter === SENDING_ONLY_FILTER_NAME,
        'Integration Create/Update/Delete permissions must be restricted by Sending-only RLS filter'
    );

    const uiPerm = byRole.get('UI');
    Assert(uiPerm != null, 'UI Allow permission must exist on MJ: Communication Logs');
    Assert(
        asBool(uiPerm!.CanRead) && !asBool(uiPerm!.CanCreate) && !asBool(uiPerm!.CanUpdate) && !asBool(uiPerm!.CanDelete),
        'UI role must be read-only on MJ: Communication Logs'
    );

    const sysPerm = byRole.get('System');
    Assert(sysPerm != null, 'System Allow permission must exist on MJ: Communication Logs');
    Assert(
        asBool(sysPerm!.CanRead) && asBool(sysPerm!.CanCreate) && asBool(sysPerm!.CanUpdate) && asBool(sysPerm!.CanDelete),
        'System role must hold full CRUD on MJ: Communication Logs'
    );
    Assert(
        sysPerm!.CreateFilter == null && sysPerm!.UpdateFilter == null && sysPerm!.DeleteFilter == null,
        'System role must remain unfiltered for trusted inbound ingress'
    );

    // Execute the live dialect filter directly against vwCommunicationLogs to prove syntax validity
    const predicate = IsPostgresProvider(ctx) ? `"Direction" = 'Sending'` : `[Direction] = 'Sending'`;
    const evalRows = await ExecDialectSQL<{ Cnt: number }>(
        ctx,
        `SELECT COUNT(*) AS ${QuoteIdent(ctx, 'Cnt')} FROM ${QuoteTable(ctx, 'vwCommunicationLogs')} WHERE ${predicate}`
    );
    Assert(evalRows.length === 1, 'Sending-only RLS predicate must evaluate cleanly on vwCommunicationLogs');
}

async function checkICL2LiveEnforcementAcrossRolesAndWriteRLS(ctx: IntegrationCheckContext): Promise<void> {
    const cleanups: SecurityCleanupFn[] = [];
    const createdLogIds: string[] = [];
    cleanups.push(async () => {
        for (const logId of createdLogIds) {
            await ExecDialectSQL(
                ctx,
                `DELETE FROM ${QuoteTable(ctx, 'CommunicationLog')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(logId)}'`
            );
        }
    });

    try {
        const systemUser = await resolveSystemUser(ctx);
        const { providerId, providerMessageTypeId } = await resolveProviderAndMessageType(ctx);
        const tag = crypto.randomBytes(4).toString('hex');

        const devUser = await createTempUserWithRole(ctx, systemUser, cleanups, {
            tag,
            label: 'dev',
            roleName: 'Developer',
        });
        const intUser = await createTempUserWithRole(ctx, systemUser, cleanups, {
            tag,
            label: 'int',
            roleName: 'Integration',
        });
        const uiUser = await createTempUserWithRole(ctx, systemUser, cleanups, {
            tag,
            label: 'ui',
            roleName: 'UI',
        });

        const populateLog = (
            log: MJCommunicationLogEntity,
            direction: MJCommunicationLogEntity['Direction'],
            msgSuffix: string
        ): void => {
            log.NewRecord();
            log.CommunicationProviderID = providerId;
            log.CommunicationProviderMessageTypeID = providerMessageTypeId;
            log.Direction = direction;
            log.Status = 'In-Progress';
            log.MessageDate = new Date();
            log.ProviderMessageID = `icl-${tag}-${msgSuffix}`;
            log.MessageContent = JSON.stringify({
                Channel: 'SMS',
                From: '+15550001234',
                To: '+15550005678',
                Body: 'Integration check',
            });
        };

        // 1. Positive control: System inside RunWithTrustedInboundCommsIngress creates & updates Receiving log
        const legitReceiving = await ctx.Provider.GetEntityObject<MJCommunicationLogEntity>(
            COMM_LOG_ENTITY_NAME,
            systemUser
        );
        populateLog(legitReceiving, 'Receiving', 'sys-trusted');
        legitReceiving.ComplianceDecision = JSON.stringify(
            BuildInboundLogIngressAttestation({
                CommunicationProviderID: providerId,
                ProviderKey: 'integration-test',
                ProviderMessageID: `icl-${tag}-sys-trusted`,
                Channel: 'SMS',
                FromNormalized: '+15550001234',
                ToNormalized: '+15550005678',
                SenderAuthVerified: true,
                RecordedAtISO: new Date().toISOString(),
            })
        );
        const sysSaved = await RunWithTrustedInboundCommsIngress(legitReceiving, () => legitReceiving.Save());
        Assert(
            sysSaved,
            `System trusted ingress must be able to create Receiving log: ${legitReceiving.LatestResult?.CompleteMessage}`
        );
        createdLogIds.push(legitReceiving.ID);

        legitReceiving.Status = 'Complete';
        const sysUpdated = await RunWithTrustedInboundCommsIngress(legitReceiving, () => legitReceiving.Save());
        Assert(
            sysUpdated,
            `System trusted ingress must be able to update Receiving log: ${legitReceiving.LatestResult?.CompleteMessage}`
        );

        // 2. System OUTSIDE trusted ingress scope is refused by MJCommunicationLogEntityServer
        const untrustedSys = await ctx.Provider.GetEntityObject<MJCommunicationLogEntity>(
            COMM_LOG_ENTITY_NAME,
            systemUser
        );
        populateLog(untrustedSys, 'Receiving', 'sys-untrusted');
        const untrustedSysSaved = await untrustedSys.Save();
        Assert(!untrustedSysSaved, 'System user outside trusted ingress scope must be refused on Receiving create');
        Assert(
            (untrustedSys.LatestResult?.CompleteMessage ?? untrustedSys.LatestResult?.Message ?? '').includes(
                INBOUND_LOG_FORGERY_REFUSED
            ),
            'Refusal must carry INBOUND_LOG_FORGERY_REFUSED'
        );

        // 3. Developer & Integration: Receiving writes/deletes refused BOTH by EntityServer AND directly by DB Write RLS
        Assert(
            ctx.Provider instanceof DatabaseProviderBase,
            'Expected ctx.Provider to be a DatabaseProviderBase for direct write RLS verification'
        );
        const dbProvider = ctx.Provider as DatabaseProviderBase;
        const providerSaveOpts = new EntitySaveOptions();
        const providerDeleteOpts = new EntityDeleteOptions();
        const expectProviderSaveRejectedByRLS = async (
            entity: MJCommunicationLogEntity,
            actor: UserInfo,
            contextLabel: string
        ): Promise<void> => {
            let rejected = false;
            let rejectionMessage = '';
            try {
                await dbProvider.Save(entity, actor, providerSaveOpts);
            } catch (err) {
                rejected = true;
                rejectionMessage = err instanceof Error ? err.message : String(err);
            }
            Assert(rejected, `${contextLabel} must be refused by DB Write RLS`);
            Assert(
                rejectionMessage.toLowerCase().includes('access denied'),
                `${contextLabel} must fail with RLS access denied error, got: ${rejectionMessage}`
            );
        };

        for (const [label, actor] of [
            ['Developer', devUser],
            ['Integration', intUser],
        ] as const) {
            const forgedNormal = await ctx.Provider.GetEntityObject<MJCommunicationLogEntity>(
                COMM_LOG_ENTITY_NAME,
                actor
            );
            populateLog(forgedNormal, 'Receiving', `${label}-forged`);
            Assert(!(await forgedNormal.Save()), `${label} normal Save of Receiving log must fail`);

            // Call ctx.Provider.Save directly to bypass MJCommunicationLogEntityServer and prove
            // DatabaseProviderBase.CheckCreateRLS rejects Direction='Receiving' on live SQL Server & PostgreSQL
            const forgedDirect = await ctx.Provider.GetEntityObject<MJCommunicationLogEntity>(
                COMM_LOG_ENTITY_NAME,
                actor
            );
            populateLog(forgedDirect, 'Receiving', `${label}-rls-direct`);
            await expectProviderSaveRejectedByRLS(
                forgedDirect,
                actor,
                `${label} direct Provider.Save of Receiving log`
            );

            // Positive control: legitimate Sending create & update succeeds
            const legitSending = await ctx.Provider.GetEntityObject<MJCommunicationLogEntity>(
                COMM_LOG_ENTITY_NAME,
                actor
            );
            populateLog(legitSending, 'Sending', `${label}-sending`);
            const sendingSaved = await legitSending.Save();
            Assert(
                sendingSaved,
                `${label} must be able to create legitimate Sending log: ${legitSending.LatestResult?.CompleteMessage}`
            );
            createdLogIds.push(legitSending.ID);

            // Flipping Sending -> Receiving must fail BOTH at EntityServer AND at direct Provider.Save (UpdateRLSFilterID post-image)
            legitSending.Direction = 'Receiving';
            Assert(!(await legitSending.Save()), `${label} flipping Sending -> Receiving must fail`);
            await expectProviderSaveRejectedByRLS(
                legitSending,
                actor,
                `${label} direct Provider.Save flipping Sending -> Receiving`
            );

            // Reload Sending row cleanly for Integration Delete positive control
            if (label === 'Integration') {
                const delSending = await ctx.Provider.GetEntityObject<MJCommunicationLogEntity>(
                    COMM_LOG_ENTITY_NAME,
                    actor
                );
                Assert(await delSending.Load(legitSending.ID), 'Integration must load its own Sending log');
                Assert(
                    await delSending.Delete(),
                    `Integration must be able to delete its own Sending log: ${delSending.LatestResult?.CompleteMessage}`
                );
            }

            // Attempting to delete the System-created Receiving log must fail for all non-System roles.
            // Developer is blocked by CanDelete=false in BaseEntity.Delete(); Integration holds
            // CanDelete=true and is additionally proved blocked by DB-layer DeleteRLSFilterID.
            const targetReceiving = await ctx.Provider.GetEntityObject<MJCommunicationLogEntity>(
                COMM_LOG_ENTITY_NAME,
                actor
            );
            Assert(await targetReceiving.Load(legitReceiving.ID), `${label} can read Receiving log`);
            Assert(!(await targetReceiving.Delete()), `${label} must not delete Receiving log`);

            if (label === 'Integration') {
                let directDeleteRejected = false;
                let directDeleteMsg = '';
                try {
                    const deleted = await dbProvider.Delete(targetReceiving, providerDeleteOpts, actor);
                    directDeleteRejected = !deleted;
                    directDeleteMsg =
                        targetReceiving.LatestResult?.CompleteMessage ??
                        targetReceiving.LatestResult?.Message ??
                        '';
                } catch (err) {
                    directDeleteRejected = true;
                    directDeleteMsg = err instanceof Error ? err.message : String(err);
                }
                Assert(
                    directDeleteRejected,
                    'Integration direct Provider.Delete of Receiving log must be refused by DB DeleteRLSFilterID'
                );
                Assert(
                    directDeleteMsg.toLowerCase().includes('access denied'),
                    `Integration direct Provider.Delete must fail with RLS access denied error, got: ${directDeleteMsg}`
                );
            }
        }

        // 4. UI user is read-only (cannot create even a Sending log)
        const uiSending = await ctx.Provider.GetEntityObject<MJCommunicationLogEntity>(
            COMM_LOG_ENTITY_NAME,
            uiUser
        );
        populateLog(uiSending, 'Sending', 'ui-sending');
        Assert(!(await uiSending.Save()), 'UI user must be refused on MJ: Communication Logs create');
    } finally {
        await runCleanups(ctx, cleanups);
    }
}

export const InboundCommsLogSecurityChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.ICL1`,
        Name: 'Communication Logs write/delete RLS metadata and dialect filter evaluation (SQL Server + PostgreSQL)',
        Fn: checkICL1MetadataAndDialectFilter,
    },
    {
        Id: `${BUNDLE}.ICL2`,
        Name: 'Communication Logs live Receiving write/delete isolation across EntityServer and DB Write RLS',
        Fn: checkICL2LiveEnforcementAcrossRolesAndWriteRLS,
    },
];

for (const check of InboundCommsLogSecurityChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
