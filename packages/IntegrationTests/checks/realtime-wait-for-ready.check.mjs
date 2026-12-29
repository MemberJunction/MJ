import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { REALTIME_READY_WORLD, countSeededRealtimeReadyWorldRecords } from '../world/realtime-wait-for-ready-world.mjs';
import { EntityInfo, UserInfo } from '../../MJCore/dist/index.js';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import { BaseRealtimeSession, RealtimeReadinessGate } from '../../AI/Core/dist/index.js';
import { BaseRealtimeBridge, BridgeReadinessGate } from '../../AI/RealtimeBridge/Base/dist/index.js';
import { LoadLiveKitBridge } from '../../AI/RealtimeBridge/Providers/LiveKit/dist/index.js';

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

function createFakeSdk(mode, roster = []) {
    let resolveConnect = null;
    let rejectConnect = null;
    return {
        sdk: {
            connect: () => {
                if (mode === 'immediate') {
                    return Promise.resolve({ BotIdentity: 'bot-int-1', RoomName: 'room-int-1' });
                }
                return new Promise((resolve, reject) => {
                    resolveConnect = resolve;
                    rejectConnect = reject;
                });
            },
            disconnect: async () => undefined,
            publishAudioFrame: () => undefined,
            flushOutboundAudio: () => undefined,
            onAudioTrack: () => undefined,
            onParticipantJoin: () => undefined,
            onParticipantLeave: () => undefined,
            getParticipants: async () => roster,
            sendDataMessage: async () => undefined,
            onDisconnected: () => undefined,
        },
        resolveConnect: () => resolveConnect?.({ BotIdentity: 'bot-int-1', RoomName: 'room-int-1' }),
        rejectConnect: (err) => rejectConnect?.(err),
    };
}

class IntegrationDeferredSession extends BaseRealtimeSession {
    constructor(deferred) {
        super();
        if (deferred) {
            this.deferReadiness();
        }
    }
    MarkLive() {
        this.markReady();
    }
    emitSessionError() {}
    SendInput() {}
    async RegisterTools() {}
    OnOutput() {}
    OnTranscript() {}
    OnToolCall() {}
    async SendToolResult() {}
    OnInterruption() {}
    OnError() {}
    OnUsage() {}
    async Close() {
        this.DisposeReconnectTimers();
    }
}

export async function runRealtimeWaitForReadyCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    const cleanup = async () => {
        const providerIds = REALTIME_READY_WORLD.bridgeProviders.map((bp) => sqlLit(bp.ID)).join(',');
        const settingIds = REALTIME_READY_WORLD.userSettings.map((s) => sqlLit(s.ID)).join(',');
        const userIds = REALTIME_READY_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIds = REALTIME_READY_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIds = REALTIME_READY_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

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

        // 1. Verify MJ: AI Bridge Providers entity metadata exists
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} = 'MJ: AI Bridge Providers'`
        );
        assert.equal(entityRows.length, 1, 'MJ: AI Bridge Providers entity metadata must exist');
        const bridgeProvidersEntityId = entityRows[0].ID;
        recordAssertion('bridge-provider-entity-verified');

        // 2. Seed multi-entity world (Companies, Roles, EntityPermissions, Users, UserRoles, UserSettings, AIBridgeProviders)
        for (const c of REALTIME_READY_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`
            );
        }

        for (const r of REALTIME_READY_WORLD.roles) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(bridgeProvidersEntityId)}, ${sqlLit(r.ID)}, ${boolLit(p, r.CanRead)}, ${boolLit(p, r.CanCreate)}, ${boolLit(p, r.CanUpdate)}, ${boolLit(p, r.CanDelete)})`
            );
        }

        for (const u of REALTIME_READY_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`
            );
        }

        for (const s of REALTIME_READY_WORLD.userSettings) {
            await db.query(
                `INSERT INTO ${tbl(p, 'UserSetting')} (${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'Setting')}, ${col(p, 'Value')}) ` +
                    `VALUES (${sqlLit(s.ID)}, ${sqlLit(s.UserID)}, ${sqlLit(s.Setting)}, ${sqlLit(s.Value)})`
            );
        }

        for (const bp of REALTIME_READY_WORLD.bridgeProviders) {
            await db.query(
                `INSERT INTO ${tbl(p, 'AIBridgeProvider')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'BridgeType')}, ${col(p, 'DriverClass')}, ${col(p, 'Status')}, ${col(p, 'SupportedFeatures')}, ${col(p, 'Configuration')}) ` +
                    `VALUES (${sqlLit(bp.ID)}, ${sqlLit(bp.Name)}, ${sqlLit(bp.Description)}, ${sqlLit(bp.BridgeType)}, ${sqlLit(bp.DriverClass)}, ${sqlLit(bp.Status)}, ${sqlLit(bp.SupportedFeatures)}, ${sqlLit(bp.Configuration)})`
            );
        }
        recordAssertion(`world-seeded-${countSeededRealtimeReadyWorldRecords()}-records`);

        // 3. Adversarial RBAC boundary checks on MJ: AI Bridge Providers
        const permRows = await db.query(
            `SELECT ${col(p, 'RoleID')} AS "RoleID", ${col(p, 'CanRead')} AS "CanRead", ${col(p, 'CanCreate')} AS "CanCreate", ${col(p, 'CanUpdate')} AS "CanUpdate" ` +
                `FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'EntityID')} = ${sqlLit(bridgeProvidersEntityId)}`
        );
        const permByRole = new Map(permRows.map((row) => [String(row.RoleID).toLowerCase(), row]));

        const adminUser = new UserInfo(null, {
            ID: REALTIME_READY_WORLD.users[0].ID,
            Name: REALTIME_READY_WORLD.users[0].Name,
            Email: REALTIME_READY_WORLD.users[0].Email,
            IsActive: true,
            Type: 'User',
            UserRoles: [{ RoleID: REALTIME_READY_WORLD.roles[0].ID, Role: REALTIME_READY_WORLD.roles[0].Name }],
        });
        const operatorUser = new UserInfo(null, {
            ID: REALTIME_READY_WORLD.users[1].ID,
            Name: REALTIME_READY_WORLD.users[1].Name,
            Email: REALTIME_READY_WORLD.users[1].Email,
            IsActive: true,
            Type: 'User',
            UserRoles: [{ RoleID: REALTIME_READY_WORLD.roles[1].ID, Role: REALTIME_READY_WORLD.roles[1].Name }],
        });
        const restrictedUser = new UserInfo(null, {
            ID: REALTIME_READY_WORLD.users[3].ID,
            Name: REALTIME_READY_WORLD.users[3].Name,
            Email: REALTIME_READY_WORLD.users[3].Email,
            IsActive: true,
            Type: 'User',
            UserRoles: [{ RoleID: REALTIME_READY_WORLD.roles[2].ID, Role: REALTIME_READY_WORLD.roles[2].Name }],
        });

        const providersEntity = new EntityInfo({
            ID: bridgeProvidersEntityId,
            Name: 'MJ: AI Bridge Providers',
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            EntityPermissions: [
                { ID: 'ep-admin', EntityID: bridgeProvidersEntityId, RoleID: REALTIME_READY_WORLD.roles[0].ID, ...permByRole.get(REALTIME_READY_WORLD.roles[0].ID.toLowerCase()) },
                { ID: 'ep-op', EntityID: bridgeProvidersEntityId, RoleID: REALTIME_READY_WORLD.roles[1].ID, ...permByRole.get(REALTIME_READY_WORLD.roles[1].ID.toLowerCase()) },
                { ID: 'ep-res', EntityID: bridgeProvidersEntityId, RoleID: REALTIME_READY_WORLD.roles[2].ID, ...permByRole.get(REALTIME_READY_WORLD.roles[2].ID.toLowerCase()) },
            ],
        });

        assert.equal(providersEntity.GetUserPermisions(adminUser).CanUpdate, true);
        assert.equal(providersEntity.GetUserPermisions(operatorUser).CanRead, true);
        assert.equal(providersEntity.GetUserPermisions(operatorUser).CanUpdate, false);
        assert.equal(providersEntity.GetUserPermisions(restrictedUser).CanRead, false);
        recordAssertion('rbac-bridge-provider-boundaries-enforced');

        // 4. Cross-package ClassFactory resolution & DB-driven LiveKitBridge WaitForReady lifecycle
        LoadLiveKitBridge();
        const activeProviderRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name", ${col(p, 'DriverClass')} AS "DriverClass", ${col(p, 'Status')} AS "Status", ${col(p, 'SupportedFeatures')} AS "SupportedFeatures" ` +
                `FROM ${tbl(p, 'AIBridgeProvider')} WHERE ${col(p, 'Status')} = 'Active' AND ${col(p, 'ID')} IN (${REALTIME_READY_WORLD.bridgeProviders.map((bp) => sqlLit(bp.ID)).join(',')})`
        );
        assert.equal(activeProviderRows.length, 2, 'Only Active AIBridgeProvider rows must be returned for dispatch');

        const settingRows = await db.query(
            `SELECT ${col(p, 'UserID')} AS "UserID", ${col(p, 'Value')} AS "Value" ` +
                `FROM ${tbl(p, 'UserSetting')} WHERE ${col(p, 'Setting')} = ${sqlLit(REALTIME_READY_WORLD.timeoutSettingKey)}`
        );
        const operatorTimeoutMs = JSON.parse(
            settingRows.find((r) => String(r.UserID).toLowerCase() === REALTIME_READY_WORLD.users[1].ID.toLowerCase()).Value
        ).timeoutMs;
        assert.equal(operatorTimeoutMs, 120);

        const primaryRow = activeProviderRows.find((r) => String(r.ID).toLowerCase() === REALTIME_READY_WORLD.bridgeProviders[0].ID.toLowerCase());
        const primaryFeatures = JSON.parse(primaryRow.SupportedFeatures);
        const bridge = MJGlobal.Instance.ClassFactory.CreateInstance(BaseRealtimeBridge, primaryRow.DriverClass);
        assert.ok(bridge, 'ClassFactory must resolve LiveKitBridge from AIBridgeProvider.DriverClass');

        // 4a. Async connect + WaitForReady resolution
        const asyncFake = createFakeSdk('deferred');
        bridge.SetSdkFactory(() => asyncFake.sdk);
        const connectPromise = bridge.Connect({
            Features: primaryFeatures,
            ProviderName: primaryRow.Name,
            Address: 'wss://livekit.example.internal',
            Configuration: { AccessToken: 'tok_seed', BotDisplayName: 'Seed Agent' },
        });
        const waitPromise = bridge.WaitForReady(2000);
        assert.equal(bridge.IsReady, false);
        asyncFake.resolveConnect();
        await connectPromise;
        await waitPromise;
        assert.equal(bridge.IsReady, true);
        await bridge.WaitForReady(0);
        await bridge.Disconnect('Explicit');
        await assert.rejects(() => bridge.WaitForReady(), /disconnected/i);
        recordAssertion('livekit-classfactory-async-waitforready-verified');

        // 4b. Adversarial timeout + AbortSignal cancellation on standby provider
        const standbyFake = createFakeSdk('deferred');
        bridge.SetSdkFactory(() => standbyFake.sdk);
        const timeoutConnect = bridge.Connect({
            Features: primaryFeatures,
            ProviderName: primaryRow.Name,
            Address: 'wss://livekit-standby.example.internal',
        });
        await assert.rejects(() => bridge.WaitForReady(40), /did not become ready within 40ms/);

        const abortController = new AbortController();
        const abortedWait = bridge.WaitForReady(2000, abortController.signal);
        abortController.abort('operator cancelled');
        await assert.rejects(() => abortedWait, (err) => err?.name === 'AbortError');

        await bridge.Disconnect('Explicit');
        standbyFake.resolveConnect();
        await assert.rejects(() => timeoutConnect, /superseded by disconnect/i);
        assert.equal(bridge.IsReady, false);
        recordAssertion('livekit-timeout-abort-and-disconnect-race-verified');

        // 5. Core IRealtimeSession backward-compatibility & RealtimeReadinessGate / BridgeReadinessGate seam checks
        const immediateSession = new IntegrationDeferredSession(false);
        await immediateSession.WaitForReady(500);

        const deferredSession = new IntegrationDeferredSession(true);
        const sessionWait = deferredSession.WaitForReady(2000);
        deferredSession.MarkLive();
        await sessionWait;

        const closingSession = new IntegrationDeferredSession(true);
        const closingWait = closingSession.WaitForReady(2000);
        await closingSession.Close();
        await assert.rejects(() => closingWait, /closed before becoming ready/i);

        const coreGate = new RealtimeReadinessGate('CoreGate', 'pending');
        coreGate.MarkReady();
        await coreGate.Wait(0);

        const bridgeGate = new BridgeReadinessGate('BridgeGate', 'pending');
        await assert.rejects(() => bridgeGate.Wait(0), /within 0ms/);
        recordAssertion('core-and-bridge-readiness-gates-verified');

        return {
            check: 'realtime-wait-for-ready',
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
