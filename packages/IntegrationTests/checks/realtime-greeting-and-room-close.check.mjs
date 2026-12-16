import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
    REALTIME_GREETING_CLOSE_WORLD,
    countSeededRealtimeGreetingCloseWorldRecords,
} from '../world/realtime-greeting-and-room-close-world.mjs';
import { EntityInfo, UserInfo } from '../../MJCore/dist/index.js';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import { BaseRealtimeSession } from '../../AI/Core/dist/index.js';
import { BaseRealtimeBridge, BridgeNativeSdkRegistry } from '../../AI/RealtimeBridge/Base/dist/index.js';
import {
    AIBridgeEngine,
    LoopbackBridge,
    MAX_MODEL_RECOVERY_ATTEMPTS,
} from '../../AI/RealtimeBridge/Server/dist/index.js';
import { LiveKitBridge } from '../../AI/RealtimeBridge/Providers/LiveKit/dist/index.js';
import {
    LiveKitAgentRoomCoordinator,
    LiveKitTokenService,
    LiveKitWebhookParser,
} from '../../LiveKitRoomServer/dist/index.js';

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

function createFakeLiveKitSdk(roomName) {
    let disconnectedCb = null;
    let audioTrackCb = null;
    let disconnectCalls = 0;
    return {
        get disconnectCalls() {
            return disconnectCalls;
        },
        sdk: {
            connect: async () => ({ BotIdentity: 'agent-rg-bot', RoomName: roomName }),
            disconnect: async () => {
                disconnectCalls++;
            },
            publishAudioFrame: () => undefined,
            flushOutboundAudio: () => undefined,
            onAudioTrack: (cb) => {
                audioTrackCb = cb;
            },
            onParticipantJoin: () => undefined,
            onParticipantLeave: () => undefined,
            getParticipants: async () => [],
            sendDataMessage: async () => undefined,
            onDisconnected: (cb) => {
                disconnectedCb = cb;
            },
        },
        emitInboundAudio: (frame) => {
            audioTrackCb?.(frame);
        },
        emitRoomDisconnected: (reason) => {
            disconnectedCb?.(reason);
        },
    };
}

class IntegrationGreetingSession extends BaseRealtimeSession {
    constructor(deferredReady = false) {
        super();
        this.heardFrames = [];
        this.spokenTurns = [];
        this.closeCalls = 0;
        this._transcriptHandler = null;
        this._closeHandler = null;
        if (deferredReady) {
            this.deferReadiness();
        }
    }
    MarkLive() {
        this.markReady();
    }
    emitSessionError() {}
    SendInput(frame) {
        this.heardFrames.push(frame);
    }
    async RegisterTools() {}
    OnOutput() {}
    OnTranscript(h) {
        this._transcriptHandler = h;
    }
    OnToolCall() {}
    async SendToolResult() {}
    OnInterruption() {}
    OnError() {}
    OnClose(h) {
        this._closeHandler = h;
    }
    OnUsage() {}
    RequestSpokenTurn(instructions) {
        this.spokenTurns.push(instructions);
        return true;
    }
    EmitTranscript(role, text, isFinal = true) {
        this._transcriptHandler?.({ Role: role, Text: text, IsFinal: isFinal });
    }
    EmitDrop() {
        this._closeHandler?.();
    }
    async Close() {
        this.closeCalls++;
        this.DisposeReconnectTimers();
    }
}

function makeInMemoryMetadataProvider() {
    const rows = new Map();
    let seq = 0;
    return {
        rows,
        provider: {
            async RunView() {
                return { Success: true, Results: [] };
            },
            async GetEntityObject() {
                let boundId = `rg-int-bridge-${++seq}`;
                const row = {
                    ID: boundId,
                    Status: 'Pending',
                    CloseReason: undefined,
                    NewRecord() {},
                    async Save() {
                        rows.set(boundId, row);
                        return true;
                    },
                    async Load(id) {
                        const existing = rows.get(id);
                        if (!existing) return false;
                        boundId = id;
                        row.ID = existing.ID;
                        row.Status = existing.Status;
                        row.CloseReason = existing.CloseReason;
                        return true;
                    },
                    LatestResult: { CompleteMessage: '' },
                };
                return row;
            },
        },
    };
}

export async function runRealtimeGreetingAndRoomCloseCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    const cleanup = async () => {
        const providerIds = REALTIME_GREETING_CLOSE_WORLD.bridgeProviders.map((bp) => sqlLit(bp.ID)).join(',');
        const settingIds = REALTIME_GREETING_CLOSE_WORLD.userSettings.map((s) => sqlLit(s.ID)).join(',');
        const userIds = REALTIME_GREETING_CLOSE_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIds = REALTIME_GREETING_CLOSE_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIds = REALTIME_GREETING_CLOSE_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

        const stmts = [
            `DELETE FROM ${tbl(p, 'AIBridgeProvider')} WHERE ${col(p, 'ID')} IN (${providerIds})`,
            `DELETE FROM ${tbl(p, 'UserSetting')} WHERE ${col(p, 'ID')} IN (${settingIds})`,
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

        // 1. Verify entity metadata exists for both bridge tables
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: AI Bridge Providers', 'MJ: AI Agent Session Bridges')`
        );
        const providerEntityMeta = entityRows.find((r) => r.Name === 'MJ: AI Bridge Providers');
        const sessionBridgeEntityMeta = entityRows.find((r) => r.Name === 'MJ: AI Agent Session Bridges');
        assert.ok(providerEntityMeta, 'MJ: AI Bridge Providers entity metadata must exist');
        assert.ok(sessionBridgeEntityMeta, 'MJ: AI Agent Session Bridges entity metadata must exist');
        recordAssertion('bridge-and-session-bridge-entities-verified');

        // 2. Seed multi-entity world (27 records)
        for (const c of REALTIME_GREETING_CLOSE_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`
            );
        }

        for (const r of REALTIME_GREETING_CLOSE_WORLD.roles) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(providerEntityMeta.ID)}, ${sqlLit(r.ID)}, ${boolLit(p, r.ProviderPerms.CanRead)}, ${boolLit(p, r.ProviderPerms.CanCreate)}, ${boolLit(p, r.ProviderPerms.CanUpdate)}, ${boolLit(p, r.ProviderPerms.CanDelete)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(sessionBridgeEntityMeta.ID)}, ${sqlLit(r.ID)}, ${boolLit(p, r.SessionBridgePerms.CanRead)}, ${boolLit(p, r.SessionBridgePerms.CanCreate)}, ${boolLit(p, r.SessionBridgePerms.CanUpdate)}, ${boolLit(p, r.SessionBridgePerms.CanDelete)})`
            );
        }

        for (const u of REALTIME_GREETING_CLOSE_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`
            );
        }

        for (const s of REALTIME_GREETING_CLOSE_WORLD.userSettings) {
            await db.query(
                `INSERT INTO ${tbl(p, 'UserSetting')} (${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'Setting')}, ${col(p, 'Value')}) ` +
                    `VALUES (${sqlLit(s.ID)}, ${sqlLit(s.UserID)}, ${sqlLit(s.Setting)}, ${sqlLit(s.Value)})`
            );
        }

        for (const bp of REALTIME_GREETING_CLOSE_WORLD.bridgeProviders) {
            await db.query(
                `INSERT INTO ${tbl(p, 'AIBridgeProvider')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'BridgeType')}, ${col(p, 'DriverClass')}, ${col(p, 'Status')}, ${col(p, 'SupportedFeatures')}, ${col(p, 'Configuration')}) ` +
                    `VALUES (${sqlLit(bp.ID)}, ${sqlLit(bp.Name)}, ${sqlLit(bp.Description)}, ${sqlLit(bp.BridgeType)}, ${sqlLit(bp.DriverClass)}, ${sqlLit(bp.Status)}, ${sqlLit(bp.SupportedFeatures)}, ${sqlLit(bp.Configuration)})`
            );
        }
        recordAssertion(`world-seeded-${countSeededRealtimeGreetingCloseWorldRecords()}-records`);

        // 3. Adversarial RBAC boundaries across Admin / Operator / Restricted Guest
        const permRows = await db.query(
            `SELECT ${col(p, 'EntityID')} AS "EntityID", ${col(p, 'RoleID')} AS "RoleID", ${col(p, 'CanRead')} AS "CanRead", ${col(p, 'CanCreate')} AS "CanCreate", ${col(p, 'CanUpdate')} AS "CanUpdate" ` +
                `FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'EntityID')} IN (${sqlLit(providerEntityMeta.ID)}, ${sqlLit(sessionBridgeEntityMeta.ID)})`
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

        const providerInfo = buildEntityInfo(
            providerEntityMeta,
            permRows.filter((r) => String(r.EntityID).toLowerCase() === String(providerEntityMeta.ID).toLowerCase())
        );
        const sessionBridgeInfo = buildEntityInfo(
            sessionBridgeEntityMeta,
            permRows.filter((r) => String(r.EntityID).toLowerCase() === String(sessionBridgeEntityMeta.ID).toLowerCase())
        );

        const makeUser = (idx) =>
            new UserInfo(null, {
                ID: REALTIME_GREETING_CLOSE_WORLD.users[idx].ID,
                Name: REALTIME_GREETING_CLOSE_WORLD.users[idx].Name,
                Email: REALTIME_GREETING_CLOSE_WORLD.users[idx].Email,
                IsActive: true,
                Type: 'User',
                UserRoles: [{ RoleID: REALTIME_GREETING_CLOSE_WORLD.roles[idx < 2 ? idx : idx === 2 ? 1 : 2].ID, Role: 'SeedRole' }],
            });

        const adminUser = makeUser(0);
        const operatorUser = makeUser(1);
        const restrictedUser = makeUser(3);

        assert.equal(providerInfo.GetUserPermisions(adminUser).CanUpdate, true);
        assert.equal(providerInfo.GetUserPermisions(operatorUser).CanRead, true);
        assert.equal(providerInfo.GetUserPermisions(operatorUser).CanUpdate, false);
        assert.equal(sessionBridgeInfo.GetUserPermisions(operatorUser).CanCreate, true);
        assert.equal(providerInfo.GetUserPermisions(restrictedUser).CanRead, false);
        assert.equal(sessionBridgeInfo.GetUserPermisions(restrictedUser).CanCreate, false);
        recordAssertion('rbac-bridge-and-session-boundaries-enforced');

        // 4. Cross-package integration: DB-driven LiveKitAgentRoomCoordinator + AIBridgeEngine greeting suppression & room close
        const activeProviders = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'DriverClass')} AS "DriverClass", ${col(p, 'Status')} AS "Status", ${col(p, 'SupportedFeatures')} AS "SupportedFeatures" ` +
                `FROM ${tbl(p, 'AIBridgeProvider')} WHERE ${col(p, 'Status')} = 'Active' AND ${col(p, 'ID')} IN (${REALTIME_GREETING_CLOSE_WORLD.bridgeProviders.map((bp) => sqlLit(bp.ID)).join(',')})`
        );
        assert.equal(activeProviders.length, 2);

        const settingRows = await db.query(
            `SELECT ${col(p, 'UserID')} AS "UserID", ${col(p, 'Value')} AS "Value" ` +
                `FROM ${tbl(p, 'UserSetting')} WHERE ${col(p, 'Setting')} = ${sqlLit(REALTIME_GREETING_CLOSE_WORLD.greetingSettingKey)}`
        );
        const operatorPolicy = JSON.parse(
            settingRows.find((r) => String(r.UserID).toLowerCase() === REALTIME_GREETING_CLOSE_WORLD.users[1].ID.toLowerCase()).Value
        );
        assert.equal(operatorPolicy.Mode, 'buffer');

        const lkRow = activeProviders.find((r) => r.DriverClass === 'LiveKitBridge');
        const loopbackRow = activeProviders.find((r) => r.DriverClass === 'LoopbackBridge');
        assert.ok(lkRow && loopbackRow);

        const engine = AIBridgeEngine.Instance;
        engine.SetHostInstanceIdentity({
            GetHostInstanceID: () => 'rg-world:1:boot',
            GetInstancePrefix: () => 'rg-world:1:',
            IsPriorBoot: () => false,
        });

        const origConfig = engine.Config.bind(engine);
        const origProviderLookup = engine.ProviderByDriverClass.bind(engine);
        const origApply = BridgeNativeSdkRegistry.Instance.Apply.bind(BridgeNativeSdkRegistry.Instance);
        const origCreateInstance = MJGlobal.Instance.ClassFactory.CreateInstance.bind(MJGlobal.Instance.ClassFactory);

        const fakeLk = createFakeLiveKitSdk('rg-world-room-1');
        const fakeLkEntity = {
            ID: lkRow.ID,
            Name: lkRow.Name,
            DriverClass: lkRow.DriverClass,
            SupportedFeaturesObject: JSON.parse(lkRow.SupportedFeatures),
        };
        const fakeLoopbackEntity = {
            ID: loopbackRow.ID,
            Name: loopbackRow.Name,
            DriverClass: loopbackRow.DriverClass,
            SupportedFeaturesObject: JSON.parse(loopbackRow.SupportedFeatures),
        };

        const coordinator = LiveKitAgentRoomCoordinator.Instance;
        coordinator.SetTokenService(
            new LiveKitTokenService({
                ServerUrl: 'wss://rg-world.livekit.cloud',
                ApiKey: 'devkey',
                ApiSecret: 'devsecretdevsecretdevsecret123456',
            })
        );
        coordinator.SetBridgeOps(engine);

        const { rows, provider } = makeInMemoryMetadataProvider();

        try {
            engine.Config = async () => undefined;
            engine.ProviderByDriverClass = (cls) => (cls === 'LiveKitBridge' ? fakeLkEntity : undefined);
            BridgeNativeSdkRegistry.Instance.Apply = (_cls, driver) => {
                if (driver instanceof LiveKitBridge) {
                    driver.SetSdkFactory(() => fakeLk.sdk);
                }
                return true;
            };
            MJGlobal.Instance.ClassFactory.CreateInstance = (baseClass, key) => {
                if (baseClass === BaseRealtimeBridge && key === 'LiveKitBridge') {
                    const bridge = new LiveKitBridge();
                    bridge.SetSdkFactory(() => fakeLk.sdk);
                    return bridge;
                }
                if (baseClass === BaseRealtimeBridge && key === 'LoopbackBridge') {
                    return new LoopbackBridge();
                }
                return origCreateInstance(baseClass, key);
            };

            // 4a. Start LiveKit room session with DB-configured buffered greeting suppression
            const lkSession = new IntegrationGreetingSession(false);
            const lkEnded = [];
            coordinator.SetSessionFactory(async () => lkSession);

            const startedLk = await coordinator.StartAgentRoomSession({
                AgentSessionID: 'rg-agent-session-lk-1',
                RoomName: 'rg-world-room-1',
                AgentName: 'Sage',
                ContextUser: operatorUser,
                MetadataProvider: provider,
                SuppressInboundAudioDuringGreeting: {
                    ...operatorPolicy,
                    GreetingInstructions: 'Hello from RG world.',
                },
                Host: {
                    OnSessionEnded: (reason) => {
                        lkEnded.push(reason);
                    },
                },
            });

            const lkActive = engine.ActiveSessions.find((s) => s.SessionBridgeID === startedLk.SessionBridgeID);
            assert.ok(lkActive, 'LiveKit active bridge session must exist');
            assert.equal(lkSession.spokenTurns.length, 1);

            // Buffer inbound audio via LiveKit room audio track while greeting plays, then finish greeting and verify flush
            fakeLk.emitInboundAudio({
                Pcm: new Uint8Array([1, 2, 3]).buffer,
                ParticipantIdentity: 'caller-1',
                DisplayName: 'Caller',
            });
            assert.equal(lkSession.heardFrames.length, 0);
            lkSession.EmitTranscript('assistant', 'Hello from RG world.', true);
            assert.equal(lkSession.heardFrames.length, 1);
            assert.equal(lkActive.GreetingSuppression.Active, false);

            // LiveKit room closes -> self-terminates immediately via BridgeDisconnectReason 'HostEnded'
            fakeLk.emitRoomDisconnected('ROOM_DELETED');
            await new Promise((r) => setTimeout(r, 20));
            assert.deepEqual(lkEnded, ['HostEnded']);
            assert.equal(coordinator.GetAgentsInRoom('rg-world-room-1').length, 0);
            assert.equal(rows.get(startedLk.SessionBridgeID).CloseReason, 'HostEnded');
            assert.equal(fakeLk.disconnectCalls, 1);
            recordAssertion('livekit-coordinator-greeting-and-room-close-verified');

            // 4b. Webhook room_finished closes any active agent in another room cleanly
            const lkSession2 = new IntegrationGreetingSession(false);
            coordinator.SetSessionFactory(async () => lkSession2);
            const startedLk2 = await coordinator.StartAgentRoomSession({
                AgentSessionID: 'rg-agent-session-lk-2',
                RoomName: 'rg-world-room-2',
                AgentName: 'Sage',
                ContextUser: operatorUser,
                MetadataProvider: provider,
            });
            const parser = new LiveKitWebhookParser(
                {
                    ServerUrl: 'wss://rg-world.livekit.cloud',
                    ApiKey: 'devkey',
                    ApiSecret: 'devsecretdevsecretdevsecret123456',
                },
                {
                    async receive() {
                        return { event: 'room_finished', room: { name: 'rg-world-room-2' } };
                    },
                }
            );
            await parser.Parse('{}', 'auth');
            await new Promise((r) => setTimeout(r, 20));
            assert.equal(coordinator.GetAgentsInRoom('rg-world-room-2').length, 0);
            assert.equal(rows.get(startedLk2.SessionBridgeID).CloseReason, 'HostEnded');
            recordAssertion('webhook-room-finished-coordinator-teardown-verified');

            // 4c. Mid-window model recovery greeting re-trigger & MAX_MODEL_RECOVERY_ATTEMPTS ceiling
            const firstModel = new IntegrationGreetingSession(false);
            const secondModel = new IntegrationGreetingSession(true);
            let recoverCalls = 0;
            const activeLoop = await engine.StartBridgeSession({
                AgentSessionID: 'rg-agent-session-loop-1',
                Provider: fakeLoopbackEntity,
                RealtimeSession: firstModel,
                Address: 'loopback://rg-recovery-room',
                ContextUser: operatorUser,
                MetadataProvider: provider,
                SuppressInboundAudioDuringGreeting: {
                    Mode: 'drop',
                    MaxDurationMs: 5000,
                    GreetingInstructions: 'Recovered greeting.',
                },
                RecoverRealtimeSession: async () => {
                    recoverCalls++;
                    return secondModel;
                },
            });

            assert.deepEqual(firstModel.spokenTurns, ['Recovered greeting.']);
            firstModel.EmitDrop();
            await new Promise((r) => setTimeout(r, 20));
            assert.equal(recoverCalls, 1);
            secondModel.MarkLive();
            await new Promise((r) => setTimeout(r, 20));
            assert.deepEqual(secondModel.spokenTurns, ['Recovered greeting.']);

            // Second mid-window drop hits MAX_MODEL_RECOVERY_ATTEMPTS and ends cleanly with CloseReason Error
            secondModel.EmitDrop();
            await new Promise((r) => setTimeout(r, 20));
            assert.equal(recoverCalls, MAX_MODEL_RECOVERY_ATTEMPTS);
            assert.equal(rows.get(activeLoop.SessionBridgeID).Status, 'Disconnected');
            assert.equal(rows.get(activeLoop.SessionBridgeID).CloseReason, 'Error');
            assert.equal(activeLoop.GreetingSuppression.Active, false);
            assert.equal(activeLoop.GreetingSuppression.FailsafeTimer, undefined);
            recordAssertion('mid-window-recovery-and-max-attempts-ceiling-verified');
        } finally {
            engine.Config = origConfig;
            engine.ProviderByDriverClass = origProviderLookup;
            BridgeNativeSdkRegistry.Instance.Apply = origApply;
            MJGlobal.Instance.ClassFactory.CreateInstance = origCreateInstance;
            for (const s of [...engine.ActiveSessions]) {
                await engine.StopBridgeSession(s.SessionBridgeID, 'Explicit');
            }
        }

        return {
            check: 'realtime-greeting-and-room-close',
            platform: p,
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        await cleanup();
        await db.close();
    }
}
