import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import '../../MJServer/node_modules/reflect-metadata/Reflect.js';
import {
    ROOM_HANDOFF_CONTEXT_WORLD,
    countSeededRoomHandoffContextWorldRecords,
} from '../world/room-handoff-context-world.mjs';
import { EntityInfo, UserInfo, WellKnownUserSource } from '../../MJCore/dist/index.js';
import {
    HandoffContextValidationError,
    HandoffOfferRegistry,
    OFFER_UNAVAILABLE,
    RoomHandoffEngine,
    ToOfferView,
    ValidateHandoffContext,
} from '../../LiveKitRoomServer/dist/index.js';
import {
    HandoffOfferChangeFilter,
    HumanHandoffResolver,
    ParseReplicatedHandoffOfferUpdate,
} from '../../MJServer/dist/resolvers/HumanHandoffResolver.js';
import { GraphQLHandoffClient } from '../../GraphQLDataProvider/dist/index.mjs';
import {
    MJ_UI_ROLE_ID,
    openEpicMRealProviderHarness,
} from './epic-m-real-provider-harness.mjs';

const require = createRequire(import.meta.url);

function escapeSql(val) {
    return String(val).replace(/'/g, "''");
}

function sqlLit(val) {
    if (val === null || val === undefined) return 'NULL';
    return `'${escapeSql(val)}'`;
}

function createDbClient() {
    const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
    const host = process.env.DB_HOST ?? 'localhost';
    const port = Number(process.env.DB_PORT ?? (platform === 'postgresql' ? 5432 : 1433));
    const database = process.env.DB_DATABASE ?? process.env.PG_DATABASE ?? '';
    const user = process.env.DB_USERNAME ?? process.env.PG_USERNAME ?? (platform === 'postgresql' ? 'mj_admin' : 'sa');
    const password = process.env.DB_PASSWORD ?? process.env.PG_PASSWORD ?? '';

    if (platform === 'postgresql') {
        const pg = require('../../PostgreSQLDataProvider/node_modules/pg');
        const pool = new pg.Pool({ host, port, database, user, password });
        return {
            platform: 'postgresql',
            async query(sqlText) {
                const res = await pool.query(sqlText);
                return res.rows ?? [];
            },
            async close() {
                await pool.end();
            },
        };
    }

    const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
    let poolPromise = null;
    const getPool = async () => {
        if (!poolPromise) {
            poolPromise = new mssql.ConnectionPool({
                server: host,
                port,
                database,
                user,
                password,
                options: {
                    encrypt: false,
                    trustServerCertificate: true,
                },
            }).connect();
        }
        return poolPromise;
    };
    return {
        platform: 'sqlserver',
        async query(sqlText) {
            const pool = await getPool();
            const res = await pool.request().query(sqlText);
            return res.recordset ?? [];
        },
        async close() {
            if (poolPromise) {
                const pool = await poolPromise;
                await pool.close();
            }
        },
    };
}

function tbl(platform, name) {
    return platform === 'postgresql' ? `__mj."${name}"` : `[__mj].[${name}]`;
}

function col(platform, name) {
    return platform === 'postgresql' ? `"${name}"` : `[${name}]`;
}

function boolLit(platform, val) {
    if (platform === 'postgresql') return val ? 'TRUE' : 'FALSE';
    return val ? '1' : '0';
}

function makeDbBackedMetadataProvider(db, p) {
    let offerCounter = 0;
    const buildOfferEntity = (initial = {}) => {
        const entity = {
            ID: initial.ID ?? '',
            InteractionID: initial.InteractionID ?? '',
            TargetUserID: initial.TargetUserID ?? '',
            OfferedByAgentID: initial.OfferedByAgentID ?? null,
            OfferedByAgent: initial.OfferedByAgent ?? 'Sage',
            Mode: initial.Mode ?? 'Warm',
            Status: initial.Status ?? 'Pending',
            RoomName: initial.RoomName ?? '',
            CallerLabel: initial.CallerLabel ?? '',
            Summary: initial.Summary ?? '',
            OfferedAt: initial.OfferedAt ? new Date(initial.OfferedAt) : new Date(),
            ExpiresAt: initial.ExpiresAt ? new Date(initial.ExpiresAt) : new Date(Date.now() + 45_000),
            RespondedAt: initial.RespondedAt ? new Date(initial.RespondedAt) : undefined,
            LatestResult: { CompleteMessage: '' },
            async Load(id) {
                const rows = await db.query(
                    `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'InteractionID')} AS "InteractionID", ` +
                        `${col(p, 'TargetUserID')} AS "TargetUserID", ${col(p, 'OfferedByAgentID')} AS "OfferedByAgentID", ` +
                        `${col(p, 'Mode')} AS "Mode", ${col(p, 'Status')} AS "Status", ` +
                        `${col(p, 'RoomName')} AS "RoomName", ${col(p, 'CallerLabel')} AS "CallerLabel", ` +
                        `${col(p, 'Summary')} AS "Summary", ${col(p, 'OfferedAt')} AS "OfferedAt", ` +
                        `${col(p, 'ExpiresAt')} AS "ExpiresAt", ${col(p, 'RespondedAt')} AS "RespondedAt" ` +
                        `FROM ${tbl(p, 'InteractionOffer')} WHERE ${col(p, 'ID')} = ${sqlLit(id)}`
                );
                if (!rows || rows.length === 0) return false;
                const row = rows[0];
                entity.ID = row.ID;
                entity.InteractionID = row.InteractionID;
                entity.TargetUserID = row.TargetUserID;
                entity.OfferedByAgentID = row.OfferedByAgentID;
                entity.Mode = row.Mode;
                entity.Status = row.Status;
                entity.RoomName = row.RoomName;
                entity.CallerLabel = row.CallerLabel;
                entity.Summary = row.Summary;
                entity.OfferedAt = row.OfferedAt ? new Date(row.OfferedAt) : new Date();
                entity.ExpiresAt = row.ExpiresAt ? new Date(row.ExpiresAt) : new Date();
                entity.RespondedAt = row.RespondedAt ? new Date(row.RespondedAt) : undefined;
                return true;
            },
            async Save() {
                if (!entity.ID) {
                    entity.ID = `88000007-7401-4001-8001-${String(++offerCounter).padStart(12, '0')}`;
                    const offeredIso = new Date(entity.OfferedAt).toISOString();
                    const expiresIso = new Date(entity.ExpiresAt).toISOString();
                    await db.query(
                        `INSERT INTO ${tbl(p, 'InteractionOffer')} ` +
                            `(${col(p, 'ID')}, ${col(p, 'InteractionID')}, ${col(p, 'TargetUserID')}, ${col(p, 'OfferedByAgentID')}, ` +
                            `${col(p, 'Mode')}, ${col(p, 'Status')}, ${col(p, 'RoomName')}, ${col(p, 'CallerLabel')}, ${col(p, 'Summary')}, ` +
                            `${col(p, 'OfferedAt')}, ${col(p, 'ExpiresAt')}) ` +
                            `VALUES (${sqlLit(entity.ID)}, ${sqlLit(entity.InteractionID)}, ${sqlLit(entity.TargetUserID)}, ${sqlLit(entity.OfferedByAgentID)}, ` +
                            `${sqlLit(entity.Mode)}, ${sqlLit(entity.Status)}, ${sqlLit(entity.RoomName)}, ${sqlLit(entity.CallerLabel)}, ${sqlLit(entity.Summary)}, ` +
                            `${sqlLit(offeredIso)}, ${sqlLit(expiresIso)})`
                    );
                } else {
                    const respondedIso = entity.RespondedAt ? new Date(entity.RespondedAt).toISOString() : null;
                    await db.query(
                        `UPDATE ${tbl(p, 'InteractionOffer')} ` +
                            `SET ${col(p, 'Status')} = ${sqlLit(entity.Status)}, ${col(p, 'RespondedAt')} = ${sqlLit(respondedIso)} ` +
                            `WHERE ${col(p, 'ID')} = ${sqlLit(entity.ID)}`
                    );
                }
                return true;
            },
        };
        return entity;
    };

    return {
        async RunView(params) {
            if (params.EntityName === 'MJ: Interactions') {
                const match = String(params.ExtraFilter ?? '').match(/RoomName = '([^']+)'/);
                const roomName = match?.[1] ?? '';
                const rows = await db.query(
                    `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'RoomName')} AS "RoomName", ${col(p, 'Status')} AS "Status" ` +
                        `FROM ${tbl(p, 'Interaction')} ` +
                        `WHERE ${col(p, 'RoomName')} = ${sqlLit(roomName)} AND ${col(p, 'Status')} = 'Active'`
                );
                return { Success: true, Results: rows };
            }
            if (params.EntityName === 'MJ: Interaction Offers') {
                const filter = String(params.ExtraFilter ?? '');
                const userMatch = filter.match(/TargetUserID = '([^']+)'/i);
                const targetUserId = userMatch?.[1];
                const rows = await db.query(
                    `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'InteractionID')} AS "InteractionID", ` +
                        `${col(p, 'TargetUserID')} AS "TargetUserID", ${col(p, 'OfferedByAgentID')} AS "OfferedByAgentID", ` +
                        `${col(p, 'Mode')} AS "Mode", ${col(p, 'Status')} AS "Status", ` +
                        `${col(p, 'RoomName')} AS "RoomName", ${col(p, 'CallerLabel')} AS "CallerLabel", ` +
                        `${col(p, 'Summary')} AS "Summary", ${col(p, 'OfferedAt')} AS "OfferedAt", ` +
                        `${col(p, 'ExpiresAt')} AS "ExpiresAt", ${col(p, 'RespondedAt')} AS "RespondedAt" ` +
                        `FROM ${tbl(p, 'InteractionOffer')}` +
                        (targetUserId ? ` WHERE ${col(p, 'TargetUserID')} = ${sqlLit(targetUserId)}` : '')
                );
                const pendingOnly = filter.includes("Status = 'Pending'") && !filter.includes('OR RespondedAt');
                const expiresMatch = filter.match(/ExpiresAt <= '([^']+)'/i);
                const expiresCutoffMs = expiresMatch ? new Date(expiresMatch[1]).getTime() : null;
                const filtered = rows.filter((r) => {
                    if (pendingOnly && r.Status !== 'Pending') return false;
                    if (expiresCutoffMs !== null) {
                        const rowExpMs = r.ExpiresAt ? new Date(r.ExpiresAt).getTime() : 0;
                        if (!(rowExpMs <= expiresCutoffMs)) return false;
                    }
                    return true;
                });
                return { Success: true, Results: filtered.map((r) => buildOfferEntity(r)) };
            }
            return { Success: true, Results: [] };
        },
        async GetEntityObject(entityName) {
            if (entityName === 'MJ: Interaction Offers') {
                return buildOfferEntity();
            }
            throw new Error(`Unexpected entity ${entityName}`);
        },
    };
}

class WorldHumanHandoffResolver extends HumanHandoffResolver {
    GetUserFromPayload(userPayload) {
        return userPayload?.userRecord;
    }
}

export async function runRoomHandoffContextCheck(dbOverride = null) {
    const isRealProviderMode = dbOverride === null;
    const harness = isRealProviderMode ? await openEpicMRealProviderHarness() : null;
    const db = harness ?? dbOverride;
    const p = db.platform;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    const cleanup = async () => {
        const interactionIds = ROOM_HANDOFF_CONTEXT_WORLD.interactions.map((i) => sqlLit(i.ID)).join(',');
        const conversationIds = ROOM_HANDOFF_CONTEXT_WORLD.conversations.map((c) => sqlLit(c.ID)).join(',');
        const settingIds = ROOM_HANDOFF_CONTEXT_WORLD.userSettings.map((s) => sqlLit(s.ID)).join(',');
        const userIds = ROOM_HANDOFF_CONTEXT_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIds = ROOM_HANDOFF_CONTEXT_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIds = ROOM_HANDOFF_CONTEXT_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

        const stmts = [
            `DELETE FROM ${tbl(p, 'InteractionOffer')} WHERE ${col(p, 'InteractionID')} IN (${interactionIds})`,
            `DELETE FROM ${tbl(p, 'Interaction')} WHERE ${col(p, 'ID')} IN (${interactionIds})`,
            `DELETE FROM ${tbl(p, 'Conversation')} WHERE ${col(p, 'ID')} IN (${conversationIds})`,
            `DELETE FROM ${tbl(p, 'UserSetting')} WHERE ${col(p, 'ID')} IN (${settingIds})`,
            `DELETE FROM ${tbl(p, 'RecordChange')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'RoleID')} IN (${roleIds})`,
            `DELETE FROM ${tbl(p, 'UserRole')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'User')} WHERE ${col(p, 'ID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'Role')} WHERE ${col(p, 'ID')} IN (${roleIds})`,
            `DELETE FROM ${tbl(p, 'Company')} WHERE ${col(p, 'ID')} IN (${compIds})`,
        ];
        for (const s of stmts) {
            try {
                await db.query(s);
            } catch {
                // Best-effort cleanup
            }
        }
    };

    const engine = RoomHandoffEngine.Instance;
    const registry = HandoffOfferRegistry.Instance;

    try {
        await cleanup();

        // 1. Verify entity metadata exists for MJ: Interactions, MJ: Interaction Offers, and MJ: Conversations
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Interactions', 'MJ: Interaction Offers', 'MJ: Conversations')`
        );
        const interactionMeta = entityRows.find((r) => r.Name === 'MJ: Interactions');
        const offerMeta = entityRows.find((r) => r.Name === 'MJ: Interaction Offers');
        const conversationMeta = entityRows.find((r) => r.Name === 'MJ: Conversations');
        assert.ok(interactionMeta, 'MJ: Interactions entity metadata must exist');
        assert.ok(offerMeta, 'MJ: Interaction Offers entity metadata must exist');
        assert.ok(conversationMeta, 'MJ: Conversations entity metadata must exist');
        recordAssertion('handoff-context-entities-verified');

        // 2. Seed multi-entity world (29 records)
        for (const c of ROOM_HANDOFF_CONTEXT_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`
            );
        }

        for (const r of ROOM_HANDOFF_CONTEXT_WORLD.roles) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(interactionMeta.ID)}, ${sqlLit(r.ID)}, ${boolLit(p, r.InteractionPerms.CanRead)}, ${boolLit(p, r.InteractionPerms.CanCreate)}, ${boolLit(p, r.InteractionPerms.CanUpdate)}, ${boolLit(p, r.InteractionPerms.CanDelete)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(offerMeta.ID)}, ${sqlLit(r.ID)}, ${boolLit(p, r.OfferPerms.CanRead)}, ${boolLit(p, r.OfferPerms.CanCreate)}, ${boolLit(p, r.OfferPerms.CanUpdate)}, ${boolLit(p, r.OfferPerms.CanDelete)})`
            );
        }

        for (const u of ROOM_HANDOFF_CONTEXT_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`
            );
        }

        for (const s of ROOM_HANDOFF_CONTEXT_WORLD.userSettings) {
            await db.query(
                `INSERT INTO ${tbl(p, 'UserSetting')} (${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'Setting')}, ${col(p, 'Value')}) ` +
                    `VALUES (${sqlLit(s.ID)}, ${sqlLit(s.UserID)}, ${sqlLit(s.Setting)}, ${sqlLit(s.Value)})`
            );
        }

        for (const ix of ROOM_HANDOFF_CONTEXT_WORLD.interactions) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Interaction')} (${col(p, 'ID')}, ${col(p, 'Channel')}, ${col(p, 'Direction')}, ${col(p, 'Status')}, ${col(p, 'RoomName')}, ${col(p, 'RemoteAddress')}, ${col(p, 'ExternalID')}) ` +
                    `VALUES (${sqlLit(ix.ID)}, ${sqlLit(ix.Channel)}, ${sqlLit(ix.Direction)}, ${sqlLit(ix.Status)}, ${sqlLit(ix.RoomName)}, ${sqlLit(ix.RemoteAddress)}, ${sqlLit(ix.ExternalID)})`
            );
        }

        for (const conv of ROOM_HANDOFF_CONTEXT_WORLD.conversations) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Conversation')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'UserID')}) ` +
                    `VALUES (${sqlLit(conv.ID)}, ${sqlLit(conv.Name)}, ${sqlLit(conv.UserID)})`
            );
        }
        recordAssertion(`world-seeded-${countSeededRoomHandoffContextWorldRecords()}-records`);

        // 3. Adversarial RBAC checks across Supervisor / Agent / Restricted Visitor
        const permRows = await db.query(
            `SELECT ${col(p, 'EntityID')} AS "EntityID", ${col(p, 'RoleID')} AS "RoleID", ${col(p, 'CanRead')} AS "CanRead", ${col(p, 'CanCreate')} AS "CanCreate", ${col(p, 'CanUpdate')} AS "CanUpdate" ` +
                `FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'EntityID')} IN (${sqlLit(interactionMeta.ID)}, ${sqlLit(offerMeta.ID)})`
        );
        const buildEntityInfo = (meta, perms) =>
            new EntityInfo({
                ID: meta.ID,
                Name: meta.Name,
                AllowCreateAPI: true,
                AllowUpdateAPI: true,
                EntityPermissions: perms.map((row, idx) => ({
                    ID: `ep-${meta.ID}-${idx}`,
                    EntityID: meta.ID,
                    RoleID: row.RoleID,
                    CanRead: Boolean(row.CanRead),
                    CanCreate: Boolean(row.CanCreate),
                    CanUpdate: Boolean(row.CanUpdate),
                    CanDelete: false,
                })),
            });

        const offerInfo = buildEntityInfo(
            offerMeta,
            permRows.filter((r) => String(r.EntityID).toLowerCase() === String(offerMeta.ID).toLowerCase())
        );

        const devRoleRows = isRealProviderMode
            ? await db.query(`SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'Role')} WHERE ${col(p, 'Name')} = 'Developer'`)
            : [];
        const realDeveloperRoleId = devRoleRows[0]?.ID;
        if (isRealProviderMode) {
            assert.ok(realDeveloperRoleId, 'Real MJ Developer role must exist in migrated DB');
        }

        const makeUser = (idx) => {
            const u = ROOM_HANDOFF_CONTEXT_WORLD.users[idx];
            const isRestricted = idx === 3;
            const userRoles = isRealProviderMode
                ? (isRestricted ? [] : [{ UserID: u.ID, RoleID: realDeveloperRoleId, Role: 'Developer' }])
                : [{ RoleID: u.RoleID, Role: 'SeedRole' }];
            return new UserInfo(isRealProviderMode ? harness.provider : null, {
                ID: u.ID,
                Name: u.Name,
                Email: u.Email,
                IsActive: true,
                Type: 'User',
                UserRoles: userRoles,
            });
        };

        const supervisorUser = makeUser(0);
        const agentUser = makeUser(1);
        const restrictedUser = makeUser(3);

        if (!isRealProviderMode) {
            assert.equal(offerInfo.GetUserPermisions(supervisorUser).CanCreate, true);
            assert.equal(offerInfo.GetUserPermisions(agentUser).CanUpdate, true);
        }
        assert.equal(offerInfo.GetUserPermisions(restrictedUser).CanRead, false);
        assert.equal(offerInfo.GetUserPermisions(restrictedUser).CanUpdate, false);
        recordAssertion('rbac-interaction-offer-boundaries-enforced');

        // 4. End-to-end RoomHandoffEngine -> HandoffOfferRegistry (real MJ provider when live) -> HumanHandoffResolver -> GraphQLHandoffClient
        const provider = isRealProviderMode ? harness.provider : makeDbBackedMetadataProvider(db, p);
        const registryContextUser = isRealProviderMode
            ? await WellKnownUserSource.Instance.GetSystemUser(provider)
            : supervisorUser;
        if (isRealProviderMode) {
            assert.ok(registryContextUser?.ID, 'Real WellKnownUserSource must resolve MJ System user');
            recordAssertion('real-mj-provider-without-rls-bypass-verified');
        }
        registry.Clear();
        registry.Configure({ Provider: provider, ContextUser: registryContextUser });
        engine.Reset();

        const publishedEvents = [];
        const startedAgents = [];
        engine.Configure({
            Presence: { IsParticipantPresent: async () => false },
            Publisher: { Publish: (evt) => publishedEvents.push(evt) },
            Notifier: { NotifyOffer: async () => {} },
            AgentStarter: async (req) => {
                startedAgents.push(req);
                return { SessionBridgeID: 'bridge-hctx-1' };
            },
        });

        const sipInteraction = ROOM_HANDOFF_CONTEXT_WORLD.interactions[0];
        const webInteraction = ROOM_HANDOFF_CONTEXT_WORLD.interactions[1];
        const richContext = {
            EscalationTrigger: 'high_value_billing_dispute',
            Verified: true,
            PersonID: ROOM_HANDOFF_CONTEXT_WORLD.persons[0].ID,
            OrganizationID: ROOM_HANDOFF_CONTEXT_WORLD.companies[0].ID,
            ConversationID: ROOM_HANDOFF_CONTEXT_WORLD.conversations[0].ID,
        };

        const sipAgentCtx = {
            RoomName: sipInteraction.RoomName,
            AgentName: 'Sage',
            CallerLabel: 'Alex Mercer (****0171)',
            ContextUser: registryContextUser,
            Provider: provider,
            InteractionID: sipInteraction.ID,
            LeaveRoom: async () => {},
            NotifyModel: () => {},
        };

        // 4a. RequestHandoff with full HandoffContext
        const startWithCtx = await engine.RequestHandoff(sipAgentCtx, {
            Mode: 'warm',
            Summary: 'Verified caller disputing invoice #4401',
            Destination: { Kind: 'user', UserID: agentUser.ID, DisplayName: 'Marcus Chen' },
            Context: richContext,
        });
        assert.deepEqual(startWithCtx, { Ok: true, Status: 'offered' });
        assert.equal(publishedEvents.length, 1);
        assert.deepEqual(publishedEvents[0].Offer.Context, richContext);
        assert.equal(publishedEvents[0].Offer.Summary, 'Verified caller disputing invoice #4401');
        assert.equal(publishedEvents[0].Offer.InteractionID, sipInteraction.ID);

        // 4b. Backward-compatible RequestHandoff omitting Context
        const webAgentCtx = {
            RoomName: webInteraction.RoomName,
            AgentName: 'Sage',
            CallerLabel: 'Web visitor',
            ContextUser: registryContextUser,
            Provider: provider,
            InteractionID: webInteraction.ID,
            LeaveRoom: async () => {},
            NotifyModel: () => {},
        };
        const startWithoutCtx = await engine.RequestHandoff(webAgentCtx, {
            Mode: 'blind',
            Summary: 'General product question',
            Destination: { Kind: 'user', UserID: supervisorUser.ID, DisplayName: 'Elena Vance' },
        });
        assert.deepEqual(startWithoutCtx, { Ok: true, Status: 'offered' });
        assert.equal('Context' in publishedEvents[1].Offer, false);
        recordAssertion('engine-and-registry-context-propagation-verified');

        // 4c. Resolver + GraphQLHandoffClient round-trip (selecting Context fields and normalizing null/omitted Context)
        const resolver = new WorldHumanHandoffResolver();
        const makeGqlProvider = (callerUser) => ({
            async ExecuteGQL(query, variables) {
                const gqlCtx = { userPayload: { userRecord: callerUser } };
                if (query.includes('MyHandoffOffers')) {
                    const offers = await resolver.MyHandoffOffers(gqlCtx);
                    return { MyHandoffOffers: offers };
                }
                if (query.includes('AcceptHandoffOffer')) {
                    const res = await resolver.AcceptHandoffOffer(variables.offerID, gqlCtx);
                    return { AcceptHandoffOffer: res };
                }
                if (query.includes('DeclineHandoffOffer')) {
                    const res = await resolver.DeclineHandoffOffer(variables.offerID, gqlCtx);
                    return { DeclineHandoffOffer: res };
                }
                throw new Error(`Unexpected GraphQL op: ${query}`);
            },
            Subscribe() {
                throw new Error('Not used in query/mutation probe');
            },
        });

        const agentClient = new GraphQLHandoffClient(makeGqlProvider(agentUser));
        const agentOffers = await agentClient.GetMyOffers();
        assert.equal(agentOffers.length, 1);
        assert.deepEqual(agentOffers[0].Context, richContext);
        assert.equal(agentOffers[0].Summary, 'Verified caller disputing invoice #4401');
        assert.equal(agentOffers[0].InteractionID, sipInteraction.ID);

        // Simulate peer instance: clear local registry memory, replay replicated offer event through OnRemoteOfferChange,
        // and verify DB-backed GetMyOffers + AcceptOffer on the peer still preserve Context
        registry.Clear();
        const replicatedOfferEvent = ParseReplicatedHandoffOfferUpdate(
            JSON.stringify({ ...publishedEvents[0], SourceServerId: 'instance-creator' }),
            'instance-peer'
        );
        assert.ok(replicatedOfferEvent, 'Replicated offer fan-out payload must parse cleanly');
        engine.OnRemoteOfferChange(replicatedOfferEvent);

        const peerOffers = await agentClient.GetMyOffers();
        assert.equal(peerOffers.length, 1);
        assert.deepEqual(peerOffers[0].Context, richContext);
        recordAssertion('peer-instance-db-offer-context-replication-verified');

        // Unauthorized user cannot accept agentUser's offer
        const restrictedClient = new GraphQLHandoffClient(makeGqlProvider(restrictedUser));
        const hijackAttempt = await restrictedClient.AcceptOffer(agentOffers[0].OfferID);
        assert.equal(hijackAttempt.Success, false);
        assert.equal(hijackAttempt.ErrorMessage, OFFER_UNAVAILABLE);
        assert.equal(
            HandoffOfferChangeFilter({
                payload: publishedEvents[0],
                context: { userPayload: { userRecord: { ID: restrictedUser.ID } } },
            }),
            false
        );

        // Target user accepts on the peer instance and receives full Context
        const accepted = await agentClient.AcceptOffer(agentOffers[0].OfferID);
        assert.equal(accepted.Success, true);
        assert.deepEqual(accepted.Offer?.Context, richContext);

        // Caller omitting Context gets clean undefined Context
        const supervisorClient = new GraphQLHandoffClient(makeGqlProvider(supervisorUser));
        const supervisorOffers = await supervisorClient.GetMyOffers();
        assert.equal(supervisorOffers.length, 1);
        assert.equal(supervisorOffers[0].Context, undefined);
        assert.equal('Context' in supervisorOffers[0], false);
        recordAssertion('resolver-and-graphql-client-full-stack-verified');

        // 5. Adversarial raw transcript array & duplicated-field guard checks across engine, registry, and fan-out parser
        const rawTranscriptRejection = await engine.RequestHandoff(
            { ...sipAgentCtx, RoomName: 'room-adversarial-raw' },
            {
                Mode: 'warm',
                Summary: 'Attempted raw transcript leak',
                Destination: { Kind: 'user', UserID: agentUser.ID, DisplayName: 'Marcus Chen' },
                Context: { Transcript: [{ speaker: 'caller', text: 'secret SSN' }] },
            }
        );
        assert.equal(rawTranscriptRejection.Ok, false);
        assert.match(rawTranscriptRejection.Error, /raw transcript arrays/i);

        await assert.rejects(
            () =>
                registry.Create({
                    RoomName: 'room-adversarial-dup',
                    TargetUserID: agentUser.ID,
                    Mode: 'warm',
                    Summary: 'Top-level summary',
                    CallerLabel: 'Caller',
                    AgentName: 'Sage',
                    Context: { Summary: 'Duplicated summary' },
                }),
            HandoffContextValidationError
        );

        assert.throws(
            () => ValidateHandoffContext(['raw line 1', 'raw line 2']),
            HandoffContextValidationError
        );

        const tamperedReplicated = ParseReplicatedHandoffOfferUpdate(
            JSON.stringify({
                UserID: agentUser.ID,
                Kind: 'offered',
                SourceServerId: 'peer-instance',
                Offer: {
                    ...ToOfferView({
                        OfferID: 'offer-tampered',
                        RoomName: sipInteraction.RoomName,
                        TargetUserID: agentUser.ID,
                        Mode: 'warm',
                        Summary: 'Legit',
                        CallerLabel: 'Caller',
                        AgentName: 'Sage',
                        Status: 'Pending',
                        CreatedAtMs: Date.now(),
                        ExpiresAtMs: Date.now() + 30_000,
                    }),
                    Context: { Messages: ['raw'] },
                },
            }),
            'local-instance'
        );
        assert.notEqual(tamperedReplicated, null);
        assert.equal(tamperedReplicated.Offer.OfferID, 'offer-tampered');
        assert.equal(tamperedReplicated.Offer.Status, 'Pending');
        assert.equal(tamperedReplicated.Offer.HandoffContext, undefined);
        recordAssertion('adversarial-raw-transcript-and-duplication-guards-verified');

        return {
            check: 'room-handoff-context',
            platform: p,
            providerMode: isRealProviderMode ? 'real-mj-data-provider' : 'in-memory-unit-override',
            ...(harness ? { roleVerification: harness.roleVerification } : {}),
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        engine.Reset();
        registry.Clear();
        registry.StopPeriodicSweep();
        await cleanup();
        await db.close();
    }
}
