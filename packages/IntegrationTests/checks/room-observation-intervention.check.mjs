import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
    ROOM_OBSERVATION_INTERVENTION_WORLD,
    countSeededRoomObservationWorldRecords,
} from '../world/room-observation-intervention-world.mjs';
import { EntityInfo, UserInfo, WellKnownUserSource } from '../../MJCore/dist/index.js';
import {
    LIVEKIT_PARTICIPANT_KIND_SIP,
    LiveKitParticipantService,
    LiveKitTokenService,
    RoomAuthorizationService,
} from '../../LiveKitRoomServer/dist/index.js';
import { InteractionLifecycleService } from '../../TelephonyAdapters/dist/telephony/interactionLifecycle.js';
import { openEpicMRealProviderHarness } from './epic-m-real-provider-harness.mjs';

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

function decodeJwtPayload(jwt) {
    const [, payload] = jwt.split('.');
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

function makeDbBackedMetadataProvider(db, p) {
    let eventCounter = 0;
    return {
        async RunView(params) {
            if (params.EntityName === 'MJ: Interactions') {
                const match = String(params.ExtraFilter ?? '').match(/RoomName='([^']+)'/);
                const roomName = match?.[1] ?? '';
                const rows = await db.query(
                    `SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'Interaction')} ` +
                        `WHERE ${col(p, 'RoomName')} = ${sqlLit(roomName)} AND ${col(p, 'Status')} IN ('Queued','Active')`
                );
                return { Success: true, Results: rows };
            }
            return { Success: true, Results: [] };
        },
        async GetEntityObject(entityName) {
            if (entityName !== 'MJ: Interaction Events') {
                throw new Error(`Unexpected entity ${entityName}`);
            }
            const id = `66000006-7301-4001-8001-${String(++eventCounter).padStart(12, '0')}`;
            const row = {
                ID: id,
                InteractionID: '',
                EventType: 'Created',
                OccurredAt: new Date(),
                ActorUserID: null,
                ActorAgentID: null,
                Details: null,
                LatestResult: { CompleteMessage: '' },
                async Save() {
                    await db.query(
                        `INSERT INTO ${tbl(p, 'InteractionEvent')} ` +
                            `(${col(p, 'ID')}, ${col(p, 'InteractionID')}, ${col(p, 'EventType')}, ${col(p, 'ActorUserID')}, ${col(p, 'Details')}) ` +
                            `VALUES (${sqlLit(row.ID)}, ${sqlLit(row.InteractionID)}, ${sqlLit(row.EventType)}, ${sqlLit(row.ActorUserID)}, ${sqlLit(row.Details)})`
                    );
                    return true;
                },
            };
            return row;
        },
    };
}

export async function runRoomObservationInterventionCheck(dbOverride = null) {
    const isRealProviderMode = dbOverride === null;
    const harness = isRealProviderMode ? await openEpicMRealProviderHarness() : null;
    const db = harness ?? dbOverride;
    const p = db.platform;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    const cleanup = async () => {
        const interactionIds = ROOM_OBSERVATION_INTERVENTION_WORLD.interactions.map((i) => sqlLit(i.ID)).join(',');
        const settingIds = ROOM_OBSERVATION_INTERVENTION_WORLD.userSettings.map((s) => sqlLit(s.ID)).join(',');
        const userIds = ROOM_OBSERVATION_INTERVENTION_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIds = ROOM_OBSERVATION_INTERVENTION_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIds = ROOM_OBSERVATION_INTERVENTION_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

        const stmts = [
            `DELETE FROM ${tbl(p, 'InteractionEvent')} WHERE ${col(p, 'InteractionID')} IN (${interactionIds})`,
            `DELETE FROM ${tbl(p, 'Interaction')} WHERE ${col(p, 'ID')} IN (${interactionIds})`,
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

    try {
        await cleanup();

        // 1. Verify entity metadata exists for MJ: Interactions and MJ: Interaction Events
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Interactions', 'MJ: Interaction Events')`
        );
        const interactionEntityMeta = entityRows.find((r) => r.Name === 'MJ: Interactions');
        const eventEntityMeta = entityRows.find((r) => r.Name === 'MJ: Interaction Events');
        assert.ok(interactionEntityMeta, 'MJ: Interactions entity metadata must exist');
        assert.ok(eventEntityMeta, 'MJ: Interaction Events entity metadata must exist');
        recordAssertion('interaction-and-event-entities-verified');

        // 2. Seed multi-entity world (27 records)
        for (const c of ROOM_OBSERVATION_INTERVENTION_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`
            );
        }

        for (const r of ROOM_OBSERVATION_INTERVENTION_WORLD.roles) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(interactionEntityMeta.ID)}, ${sqlLit(r.ID)}, ${boolLit(p, r.InteractionPerms.CanRead)}, ${boolLit(p, r.InteractionPerms.CanCreate)}, ${boolLit(p, r.InteractionPerms.CanUpdate)}, ${boolLit(p, r.InteractionPerms.CanDelete)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(eventEntityMeta.ID)}, ${sqlLit(r.ID)}, ${boolLit(p, r.EventPerms.CanRead)}, ${boolLit(p, r.EventPerms.CanCreate)}, ${boolLit(p, r.EventPerms.CanUpdate)}, ${boolLit(p, r.EventPerms.CanDelete)})`
            );
        }

        for (const u of ROOM_OBSERVATION_INTERVENTION_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`
            );
        }

        for (const s of ROOM_OBSERVATION_INTERVENTION_WORLD.userSettings) {
            await db.query(
                `INSERT INTO ${tbl(p, 'UserSetting')} (${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'Setting')}, ${col(p, 'Value')}) ` +
                    `VALUES (${sqlLit(s.ID)}, ${sqlLit(s.UserID)}, ${sqlLit(s.Setting)}, ${sqlLit(s.Value)})`
            );
        }

        for (const ix of ROOM_OBSERVATION_INTERVENTION_WORLD.interactions) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Interaction')} (${col(p, 'ID')}, ${col(p, 'Channel')}, ${col(p, 'Direction')}, ${col(p, 'Status')}, ${col(p, 'RoomName')}, ${col(p, 'RemoteAddress')}, ${col(p, 'ExternalID')}) ` +
                    `VALUES (${sqlLit(ix.ID)}, ${sqlLit(ix.Channel)}, ${sqlLit(ix.Direction)}, ${sqlLit(ix.Status)}, ${sqlLit(ix.RoomName)}, ${sqlLit(ix.RemoteAddress)}, ${sqlLit(ix.ExternalID)})`
            );
        }
        recordAssertion(`world-seeded-${countSeededRoomObservationWorldRecords()}-records`);

        // 3. Adversarial RBAC checks across Admin / Observer / Restricted Visitor
        const permRows = await db.query(
            `SELECT ${col(p, 'EntityID')} AS "EntityID", ${col(p, 'RoleID')} AS "RoleID", ${col(p, 'CanRead')} AS "CanRead", ${col(p, 'CanCreate')} AS "CanCreate", ${col(p, 'CanUpdate')} AS "CanUpdate" ` +
                `FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'EntityID')} IN (${sqlLit(interactionEntityMeta.ID)}, ${sqlLit(eventEntityMeta.ID)})`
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

        const interactionInfo = buildEntityInfo(
            interactionEntityMeta,
            permRows.filter((r) => String(r.EntityID).toLowerCase() === String(interactionEntityMeta.ID).toLowerCase())
        );
        const eventInfo = buildEntityInfo(
            eventEntityMeta,
            permRows.filter((r) => String(r.EntityID).toLowerCase() === String(eventEntityMeta.ID).toLowerCase())
        );

        const makeUser = (idx) =>
            new UserInfo(null, {
                ID: ROOM_OBSERVATION_INTERVENTION_WORLD.users[idx].ID,
                Name: ROOM_OBSERVATION_INTERVENTION_WORLD.users[idx].Name,
                Email: ROOM_OBSERVATION_INTERVENTION_WORLD.users[idx].Email,
                IsActive: true,
                Type: 'User',
                UserRoles: [{ RoleID: ROOM_OBSERVATION_INTERVENTION_WORLD.users[idx].RoleID, Role: 'SeedRole' }],
            });

        const adminUser = makeUser(0);
        const fullObserverUser = makeUser(1);
        const readOnlyObserverUser = makeUser(2);
        const restrictedUser = makeUser(3);

        assert.equal(interactionInfo.GetUserPermisions(adminUser).CanUpdate, true);
        assert.equal(interactionInfo.GetUserPermisions(fullObserverUser).CanRead, true);
        assert.equal(eventInfo.GetUserPermisions(fullObserverUser).CanCreate, true);
        assert.equal(interactionInfo.GetUserPermisions(restrictedUser).CanRead, false);
        assert.equal(eventInfo.GetUserPermisions(restrictedUser).CanCreate, false);
        recordAssertion('rbac-interaction-and-event-boundaries-enforced');

        // 4. Cross-package RoomAuthorizationService fail-closed default + DB-policy hook + Token/Participant + Audit
        const authService = RoomAuthorizationService.Instance;
        const lifecycle = InteractionLifecycleService.Instance;
        const provider = isRealProviderMode ? harness.provider : makeDbBackedMetadataProvider(db, p);
        const auditContextUser = isRealProviderMode
            ? await WellKnownUserSource.Instance.GetSystemUser(provider)
            : fullObserverUser;
        if (isRealProviderMode) {
            assert.ok(auditContextUser?.ID, 'Real WellKnownUserSource must resolve MJ System user');
            recordAssertion('real-mj-provider-without-rls-bypass-verified');
        }
        const sipRoom = ROOM_OBSERVATION_INTERVENTION_WORLD.interactions[0].RoomName;
        lifecycle.ForgetRoomInteraction(sipRoom);

        try {
            // 4a. Fail-closed when no observer authorizer is registered
            authService.RegisterObserverAuthorizer(undefined);
            const unregisteredDeny = await authService.AuthorizeRoomObservation(sipRoom, fullObserverUser, {
                Mode: 'observe',
                Provider: provider,
            });
            assert.equal(unregisteredDeny.Authorized, false);

            // 4b. Register DB-backed policy hook reading UserSetting rows
            const settingRows = await db.query(
                `SELECT ${col(p, 'UserID')} AS "UserID", ${col(p, 'Value')} AS "Value" ` +
                    `FROM ${tbl(p, 'UserSetting')} WHERE ${col(p, 'Setting')} = ${sqlLit(ROOM_OBSERVATION_INTERVENTION_WORLD.observationSettingKey)}`
            );
            const policyByUser = new Map(
                settingRows.map((row) => [String(row.UserID).toLowerCase(), JSON.parse(row.Value)])
            );

            authService.RegisterObserverAuthorizer(async (ctx) => {
                const policy = policyByUser.get(String(ctx.User.ID).toLowerCase());
                if (!policy) {
                    return { Authorized: false, Reason: 'No observation policy configured for user.' };
                }
                if (ctx.Mode === 'observe' && policy.allowObserve) {
                    return {
                        Authorized: true,
                        Mode: ctx.Mode,
                        GrantedPermissions: { Hidden: true, CanPublish: false, CanSubscribe: true },
                    };
                }
                if (ctx.Mode === 'barge' && policy.allowBarge) {
                    return {
                        Authorized: true,
                        Mode: ctx.Mode,
                        GrantedPermissions: { Hidden: false, CanPublish: true, CanSubscribe: true },
                    };
                }
                if (ctx.Mode === 'whisper' && policy.allowWhisper) {
                    return { Authorized: true, Mode: ctx.Mode };
                }
                return { Authorized: false, Reason: `Policy denies mode '${ctx.Mode}'.` };
            });

            const restrictedDecision = await authService.AuthorizeRoomObservation(sipRoom, restrictedUser, {
                Mode: 'observe',
                Provider: provider,
            });
            assert.equal(restrictedDecision.Authorized, false);

            const limitedBargeDeny = await authService.AuthorizeRoomObservation(sipRoom, readOnlyObserverUser, {
                Mode: 'barge',
                Provider: provider,
            });
            assert.equal(limitedBargeDeny.Authorized, false);

            const observerAllow = await authService.AuthorizeRoomObservation(sipRoom, fullObserverUser, {
                Mode: 'observe',
                Provider: provider,
            });
            assert.equal(observerAllow.Authorized, true);
            assert.equal(observerAllow.GrantedPermissions?.Hidden, true);
            recordAssertion('observer-authorizer-fail-closed-and-policy-verified');

            // 4c. Mint hidden observer token, promote via UpdateParticipantPermissions, fail closed on SIP UpdateTrackSubscriptions
            const lkConfig = {
                ServerUrl: 'wss://obs-world.livekit.cloud',
                ApiKey: 'devkey',
                ApiSecret: 'devsecretdevsecretdevsecret123456',
            };
            const tokens = new LiveKitTokenService(lkConfig);
            const observerToken = await tokens.MintObserverToken(sipRoom, 'obs-jordan', 'Jordan Reyes');
            const jwtPayload = decodeJwtPayload(observerToken.Token);
            assert.equal(jwtPayload.video.hidden, true);
            assert.equal(jwtPayload.video.canPublish, false);
            assert.equal(JSON.parse(jwtPayload.metadata).mjRole, 'observer');

            const participantUpdateCalls = [];
            const subscriptionCalls = [];
            const participantsSvc = new LiveKitParticipantService(lkConfig, {
                getParticipant: async (_room, identity) => ({
                    identity,
                    kind: identity === 'sip-caller-1' ? LIVEKIT_PARTICIPANT_KIND_SIP : 0,
                    permission: {
                        canSubscribe: true,
                        canPublish: false,
                        canPublishData: false,
                        canPublishSources: [],
                        hidden: identity === 'obs-jordan',
                        recorder: false,
                        canUpdateMetadata: false,
                        canSubscribeMetrics: false,
                    },
                }),
                updateParticipant: async (room, identity, options) => {
                    participantUpdateCalls.push({ room, identity, options });
                    return { identity, name: room };
                },
                updateSubscriptions: async (room, identity, trackSids, subscribe) => {
                    subscriptionCalls.push({ room, identity, trackSids, subscribe });
                },
                listParticipants: async () => [
                    { identity: 'sip-caller-1', kind: LIVEKIT_PARTICIPANT_KIND_SIP },
                    { identity: 'obs-jordan', kind: 0 },
                ],
            });

            const bargeAuth = await authService.AuthorizeRoomObservation(sipRoom, fullObserverUser, {
                Mode: 'barge',
                Provider: provider,
            });
            assert.equal(bargeAuth.Authorized, true);
            const bargePromote = await participantsSvc.UpdateParticipantPermissions({
                RoomName: sipRoom,
                Identity: 'obs-jordan',
                CanPublish: true,
                Hidden: false,
            });
            assert.equal(bargePromote.Success, true);
            assert.equal(participantUpdateCalls.length, 1);
            assert.equal(participantUpdateCalls[0].options.permission.canPublish, true);
            assert.equal(participantUpdateCalls[0].options.permission.canSubscribe, true);
            assert.equal(participantUpdateCalls[0].options.permission.hidden, false);

            const sipWhisperAttempt = await participantsSvc.UpdateTrackSubscriptions({
                RoomName: sipRoom,
                Identity: 'sip-caller-1',
                TrackSids: ['TR_obs_audio'],
                Subscribe: false,
            });
            assert.equal(sipWhisperAttempt.Success, false);
            assert.equal(subscriptionCalls.length, 0);
            recordAssertion('hidden-token-barge-promotion-and-fail-closed-sip-whisper-verified');

            // 4d. Audit observation, denied barge, and active barge transitions through InteractionLifecycleService.RecordEvent
            await lifecycle.RecordRoomObservationTransition({
                RoomName: sipRoom,
                Transition: 'ObservationStarted',
                ObserverIdentity: 'obs-jordan',
                Authorized: true,
                ActorUserID: fullObserverUser.ID,
                ContextUser: auditContextUser,
                MetadataProvider: provider,
            });
            await lifecycle.RecordRoomObservationTransition({
                RoomName: sipRoom,
                Transition: 'BargeDenied',
                ObserverIdentity: 'obs-samira',
                Authorized: false,
                Reason: limitedBargeDeny.Reason,
                ActorUserID: readOnlyObserverUser.ID,
                ContextUser: auditContextUser,
                MetadataProvider: provider,
            });
            await lifecycle.RecordRoomObservationTransition({
                RoomName: sipRoom,
                Transition: 'BargeStarted',
                ObserverIdentity: 'obs-jordan',
                Authorized: true,
                ActorUserID: fullObserverUser.ID,
                ContextUser: auditContextUser,
                MetadataProvider: provider,
            });

            const persistedEvents = await db.query(
                `SELECT ${col(p, 'InteractionID')} AS "InteractionID", ${col(p, 'EventType')} AS "EventType", ${col(p, 'ActorUserID')} AS "ActorUserID", ${col(p, 'Details')} AS "Details" ` +
                    `FROM ${tbl(p, 'InteractionEvent')} WHERE ${col(p, 'InteractionID')} = ${sqlLit(ROOM_OBSERVATION_INTERVENTION_WORLD.interactions[0].ID)}`
            );
            assert.equal(persistedEvents.length, 3);
            assert.equal(persistedEvents.filter((e) => e.EventType === 'Escalated').length, 2);
            assert.equal(persistedEvents.filter((e) => e.EventType === 'Declined').length, 1);
            assert.equal(
                persistedEvents.every((e) => JSON.parse(e.Details).AuditCategory === 'RoomObservation'),
                true
            );
            recordAssertion('observation-and-intervention-audit-events-persisted');
        } finally {
            authService.RegisterObserverAuthorizer(undefined);
            lifecycle.ForgetRoomInteraction(sipRoom);
        }

        return {
            check: 'room-observation-intervention',
            platform: p,
            providerMode: isRealProviderMode ? 'real-mj-data-provider' : 'in-memory-unit-override',
            ...(harness ? { roleVerification: harness.roleVerification } : {}),
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        await cleanup();
        await db.close();
    }
}
