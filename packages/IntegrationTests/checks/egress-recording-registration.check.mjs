import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../../MJServer/node_modules/reflect-metadata/Reflect.js';
import {
    EGRESS_RECORDING_REGISTRATION_WORLD,
    countSeededEgressRecordingWorldRecords,
} from '../world/egress-recording-registration-world.mjs';
import { EntityInfo, UserInfo } from '../../MJCore/dist/index.js';
import { BUILT_IN_CONVERSATION_TYPE_IDS } from '../../MJCoreEntities/dist/index.js';
import { FileStorageEngine } from '../../MJStorage/dist/index.js';
import { LiveKitEgressService } from '../../LiveKitRoomServer/dist/index.js';
import {
    RegisterEgressRecordingFile,
    RegisterMeetingRecordingFile,
    ResolveRecordingContentType,
} from '../../MJServer/dist/resolvers/meetingRecordingRegistration.js';
import {
    BuildEgressSink,
    RecordingKeySegment,
} from '../../MJServer/dist/resolvers/meetingRecordingStorage.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

function makeDbBackedMetadataProvider(db, p, createdFileIds, createdConversationIds) {
    let fileCounter = 0;
    let convCounter = 0;

    const buildFileEntity = () => {
        const entity = {
            ID: '',
            Name: '',
            ContentType: null,
            ProviderID: '',
            ProviderKey: null,
            Status: 'Pending',
            LatestResult: { CompleteMessage: '' },
            NewRecord() {},
            async Save() {
                if (!entity.ID) {
                    entity.ID = `88000008-7501-4001-8001-${String(++fileCounter).padStart(12, '0')}`;
                    createdFileIds.push(entity.ID);
                    await db.query(
                        `INSERT INTO ${tbl(p, 'File')} ` +
                            `(${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'ProviderID')}, ${col(p, 'ContentType')}, ${col(p, 'ProviderKey')}, ${col(p, 'Status')}) ` +
                            `VALUES (${sqlLit(entity.ID)}, ${sqlLit(entity.Name)}, ${sqlLit(entity.ProviderID)}, ${sqlLit(entity.ContentType)}, ${sqlLit(entity.ProviderKey)}, ${sqlLit(entity.Status)})`
                    );
                }
                return true;
            },
        };
        return entity;
    };

    const buildConversationEntity = () => {
        const entity = {
            ID: '',
            UserID: '',
            Name: '',
            TypeID: null,
            ExternalID: null,
            ApplicationScope: 'Global',
            RecordingFileID: null,
            EgressID: null,
            LatestResult: { CompleteMessage: '' },
            NewRecord() {},
            async Load(id) {
                const rows = await db.query(
                    `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'UserID')} AS "UserID", ${col(p, 'Name')} AS "Name", ` +
                        `${col(p, 'ExternalID')} AS "ExternalID", ${col(p, 'RecordingFileID')} AS "RecordingFileID", ` +
                        `${col(p, 'EgressID')} AS "EgressID" ` +
                        `FROM ${tbl(p, 'Conversation')} WHERE ${col(p, 'ID')} = ${sqlLit(id)}`
                );
                if (!rows || rows.length === 0) return false;
                const row = rows[0];
                entity.ID = row.ID;
                entity.UserID = row.UserID;
                entity.Name = row.Name;
                entity.ExternalID = row.ExternalID;
                entity.RecordingFileID = row.RecordingFileID;
                entity.EgressID = row.EgressID;
                return true;
            },
            async Save() {
                if (!entity.ID) {
                    entity.ID = `77000008-7501-4001-8001-${String(++convCounter).padStart(12, '0')}`;
                    createdConversationIds.push(entity.ID);
                    await db.query(
                        `INSERT INTO ${tbl(p, 'Conversation')} ` +
                            `(${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'Name')}, ${col(p, 'TypeID')}, ${col(p, 'ExternalID')}, ${col(p, 'ApplicationScope')}, ${col(p, 'RecordingFileID')}, ${col(p, 'EgressID')}) ` +
                            `VALUES (${sqlLit(entity.ID)}, ${sqlLit(entity.UserID)}, ${sqlLit(entity.Name)}, ${sqlLit(entity.TypeID)}, ${sqlLit(entity.ExternalID)}, ${sqlLit(entity.ApplicationScope ?? 'Global')}, ${sqlLit(entity.RecordingFileID)}, ${sqlLit(entity.EgressID)})`
                    );
                } else {
                    await db.query(
                        `UPDATE ${tbl(p, 'Conversation')} ` +
                            `SET ${col(p, 'RecordingFileID')} = ${sqlLit(entity.RecordingFileID)}, ${col(p, 'EgressID')} = ${sqlLit(entity.EgressID)} ` +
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
            if (params.EntityName === 'MJ: Conversations') {
                const filter = String(params.ExtraFilter ?? '');
                const egressMatch = filter.match(/EgressID='([^']+)'/i);
                const extMatch = filter.match(/ExternalID='([^']+)'/i);
                if (egressMatch) {
                    const rows = await db.query(
                        `SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'Conversation')} ` +
                            `WHERE ${col(p, 'EgressID')} = ${sqlLit(egressMatch[1])}`
                    );
                    return { Success: true, Results: rows };
                }
                if (extMatch) {
                    const rows = await db.query(
                        `SELECT ${col(p, 'ID')} AS "ID" FROM ${tbl(p, 'Conversation')} ` +
                            `WHERE ${col(p, 'ExternalID')} = ${sqlLit(extMatch[1])}`
                    );
                    return { Success: true, Results: rows };
                }
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        },
        async GetEntityObject(entityName) {
            if (entityName === 'MJ: Files') {
                return buildFileEntity();
            }
            if (entityName === 'MJ: Conversations') {
                return buildConversationEntity();
            }
            throw new Error(`Unexpected entity ${entityName}`);
        },
    };
}

export async function runEgressRecordingRegistrationCheck(dbOverride = null) {
    const db = dbOverride ?? createDbClient();
    const p = db.platform;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);
    const createdFileIds = [];
    const createdConversationIds = [];

    const prevSinkEnv = process.env.MJ_MEETING_RECORDING_STORAGE_PROVIDER;
    const prevCanonEnv = process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER;

    const cleanup = async () => {
        const allConvIds = [...EGRESS_RECORDING_REGISTRATION_WORLD.conversations.map((c) => c.ID), ...createdConversationIds]
            .map((id) => sqlLit(id))
            .join(',');
        const allFileIds = createdFileIds.map((id) => sqlLit(id)).join(',');
        const providerIds = EGRESS_RECORDING_REGISTRATION_WORLD.storageProviders.map((sp) => sqlLit(sp.ID)).join(',');
        const interactionIds = EGRESS_RECORDING_REGISTRATION_WORLD.interactions.map((i) => sqlLit(i.ID)).join(',');
        const settingIds = EGRESS_RECORDING_REGISTRATION_WORLD.userSettings.map((s) => sqlLit(s.ID)).join(',');
        const userIds = EGRESS_RECORDING_REGISTRATION_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIds = EGRESS_RECORDING_REGISTRATION_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIds = EGRESS_RECORDING_REGISTRATION_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

        const stmts = [
            `UPDATE ${tbl(p, 'Conversation')} SET ${col(p, 'RecordingFileID')} = NULL WHERE ${col(p, 'ID')} IN (${allConvIds})`,
            ...(allFileIds ? [`DELETE FROM ${tbl(p, 'File')} WHERE ${col(p, 'ID')} IN (${allFileIds})`] : []),
            `DELETE FROM ${tbl(p, 'Conversation')} WHERE ${col(p, 'ID')} IN (${allConvIds})`,
            `DELETE FROM ${tbl(p, 'Interaction')} WHERE ${col(p, 'ID')} IN (${interactionIds})`,
            `DELETE FROM ${tbl(p, 'FileStorageProvider')} WHERE ${col(p, 'ID')} IN (${providerIds})`,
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

    const storageEngine = FileStorageEngine.Instance;
    const origConfig = storageEngine.Config.bind(storageEngine);
    const origGetAccounts = storageEngine.GetAccountsByProviderID.bind(storageEngine);
    const origGetDriver = storageEngine.GetDriver.bind(storageEngine);
    const origUploadFile = storageEngine.UploadFile.bind(storageEngine);

    try {
        await cleanup();

        // 1. Verify entity metadata exists for MJ: Files, MJ: Conversations, MJ: File Storage Providers
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'Entity')} WHERE ${col(p, 'Name')} IN ('MJ: Files', 'MJ: Conversations', 'MJ: File Storage Providers')`
        );
        const fileMeta = entityRows.find((r) => r.Name === 'MJ: Files');
        const convMeta = entityRows.find((r) => r.Name === 'MJ: Conversations');
        const storageProviderMeta = entityRows.find((r) => r.Name === 'MJ: File Storage Providers');
        assert.ok(fileMeta, 'MJ: Files entity metadata must exist');
        assert.ok(convMeta, 'MJ: Conversations entity metadata must exist');
        assert.ok(storageProviderMeta, 'MJ: File Storage Providers entity metadata must exist');
        recordAssertion('recording-entity-metadata-verified');

        // 2. Seed multi-entity world (26 records)
        for (const c of EGRESS_RECORDING_REGISTRATION_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`
            );
        }

        for (const r of EGRESS_RECORDING_REGISTRATION_WORLD.roles) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.Name)}, ${sqlLit(r.Description)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(fileMeta.ID)}, ${sqlLit(r.ID)}, ${boolLit(p, r.FilePerms.CanRead)}, ${boolLit(p, r.FilePerms.CanCreate)}, ${boolLit(p, r.FilePerms.CanUpdate)}, ${boolLit(p, r.FilePerms.CanDelete)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(convMeta.ID)}, ${sqlLit(r.ID)}, ${boolLit(p, r.ConversationPerms.CanRead)}, ${boolLit(p, r.ConversationPerms.CanCreate)}, ${boolLit(p, r.ConversationPerms.CanUpdate)}, ${boolLit(p, r.ConversationPerms.CanDelete)})`
            );
        }

        for (const u of EGRESS_RECORDING_REGISTRATION_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`
            );
        }

        for (const s of EGRESS_RECORDING_REGISTRATION_WORLD.userSettings) {
            await db.query(
                `INSERT INTO ${tbl(p, 'UserSetting')} (${col(p, 'ID')}, ${col(p, 'UserID')}, ${col(p, 'Setting')}, ${col(p, 'Value')}) ` +
                    `VALUES (${sqlLit(s.ID)}, ${sqlLit(s.UserID)}, ${sqlLit(s.Setting)}, ${sqlLit(s.Value)})`
            );
        }

        for (const sp of EGRESS_RECORDING_REGISTRATION_WORLD.storageProviders) {
            await db.query(
                `INSERT INTO ${tbl(p, 'FileStorageProvider')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'ServerDriverKey')}, ${col(p, 'ClientDriverKey')}, ${col(p, 'Priority')}, ${col(p, 'IsActive')}, ${col(p, 'SupportsSearch')}, ${col(p, 'RequiresOAuth')}) ` +
                    `VALUES (${sqlLit(sp.ID)}, ${sqlLit(sp.Name)}, ${sqlLit(sp.Description)}, ${sqlLit(sp.ServerDriverKey)}, ${sqlLit(sp.ClientDriverKey)}, ${sp.Priority}, ${boolLit(p, sp.IsActive)}, ${boolLit(p, sp.SupportsSearch)}, ${boolLit(p, sp.RequiresOAuth)})`
            );
        }

        for (const ix of EGRESS_RECORDING_REGISTRATION_WORLD.interactions) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Interaction')} (${col(p, 'ID')}, ${col(p, 'Channel')}, ${col(p, 'Direction')}, ${col(p, 'Status')}, ${col(p, 'RoomName')}, ${col(p, 'RemoteAddress')}, ${col(p, 'ExternalID')}) ` +
                    `VALUES (${sqlLit(ix.ID)}, ${sqlLit(ix.Channel)}, ${sqlLit(ix.Direction)}, ${sqlLit(ix.Status)}, ${sqlLit(ix.RoomName)}, ${sqlLit(ix.RemoteAddress)}, ${sqlLit(ix.ExternalID)})`
            );
        }

        for (const conv of EGRESS_RECORDING_REGISTRATION_WORLD.conversations) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Conversation')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'UserID')}, ${col(p, 'TypeID')}, ${col(p, 'ExternalID')}, ${col(p, 'ApplicationScope')}) ` +
                    `VALUES (${sqlLit(conv.ID)}, ${sqlLit(conv.Name)}, ${sqlLit(conv.UserID)}, ${sqlLit(BUILT_IN_CONVERSATION_TYPE_IDS.MEETING_ROOM)}, ${sqlLit(conv.ExternalID)}, 'Global')`
            );
        }
        recordAssertion(`world-seeded-${countSeededEgressRecordingWorldRecords()}-records`);

        // 3. RBAC permission boundary checks for MJ: Files and MJ: Conversations
        const permRows = await db.query(
            `SELECT ${col(p, 'EntityID')} AS "EntityID", ${col(p, 'RoleID')} AS "RoleID", ${col(p, 'CanRead')} AS "CanRead", ${col(p, 'CanCreate')} AS "CanCreate", ${col(p, 'CanUpdate')} AS "CanUpdate" ` +
                `FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'EntityID')} IN (${sqlLit(fileMeta.ID)}, ${sqlLit(convMeta.ID)})`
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

        const fileEntityInfo = buildEntityInfo(
            fileMeta,
            permRows.filter((r) => String(r.EntityID).toLowerCase() === String(fileMeta.ID).toLowerCase())
        );
        const makeUser = (idx) =>
            new UserInfo(null, {
                ID: EGRESS_RECORDING_REGISTRATION_WORLD.users[idx].ID,
                Name: EGRESS_RECORDING_REGISTRATION_WORLD.users[idx].Name,
                Email: EGRESS_RECORDING_REGISTRATION_WORLD.users[idx].Email,
                IsActive: true,
                Type: 'User',
                UserRoles: [{ RoleID: EGRESS_RECORDING_REGISTRATION_WORLD.users[idx].RoleID, Role: 'SeedRole' }],
            });

        const supervisorUser = makeUser(0);
        const agentUser = makeUser(1);
        const restrictedUser = makeUser(3);

        assert.equal(fileEntityInfo.GetUserPermisions(supervisorUser).CanCreate, true);
        assert.equal(fileEntityInfo.GetUserPermisions(agentUser).CanCreate, true);
        assert.equal(fileEntityInfo.GetUserPermisions(restrictedUser).CanRead, false);
        assert.equal(fileEntityInfo.GetUserPermisions(restrictedUser).CanCreate, false);
        recordAssertion('rbac-file-registration-boundaries-enforced');

        // 4. Pure LiveKitEgressService AudioOnly, FileType, and StartTrackRecording check (with zero MJStorage coupling)
        const egressSource = fs.readFileSync(
            path.resolve(__dirname, '../../LiveKitRoomServer/src/livekit-egress-service.ts'),
            'utf8'
        );
        assert.equal(/@memberjunction\/storage|FileStorageEngine/.test(egressSource), false);

        const sdkCalls = [];
        const egressService = new LiveKitEgressService(
            { ServerUrl: 'wss://world.livekit.cloud', ApiKey: 'worldkey', ApiSecret: 'worldsecretworldsecretworldsecret123' },
            {
                async startRoomCompositeEgress(roomName, output, opts) {
                    sdkCalls.push({ kind: 'composite', roomName, output, opts });
                    return { egressId: 'eg-world-audio-1', roomName, status: 'EGRESS_ACTIVE', fileResults: [] };
                },
                async startTrackEgress(roomName, output, trackId) {
                    sdkCalls.push({ kind: 'track', roomName, output, trackId });
                    return {
                        egressId: 'eg-world-track-1',
                        roomName,
                        status: 'EGRESS_ACTIVE',
                        request: { case: 'track', value: { roomName, trackId } },
                        fileResults: [],
                    };
                },
                async stopEgress(egressId) {
                    return { egressId, roomName: EGRESS_RECORDING_REGISTRATION_WORLD.interactions[0].RoomName, status: 'EGRESS_COMPLETE', fileResults: [] };
                },
                async listEgress() {
                    return [];
                },
            }
        );

        const s3Sink = BuildEgressSink(
            'AWS S3 Storage',
            { defaultBucket: 'world-recordings', region: 'us-east-1', accessKeyID: 'AKIA-WORLD', secretAccessKey: 'SECRET-WORLD' },
            'EGR_World_S3_Sink'
        );

        const audioStarted = await egressService.StartRoomRecording({
            RoomName: EGRESS_RECORDING_REGISTRATION_WORLD.interactions[0].RoomName,
            Storage: s3Sink,
            RecordingMode: 'AudioOnly',
            FileType: 'OGG',
            Filepath: `${RecordingKeySegment(EGRESS_RECORDING_REGISTRATION_WORLD.interactions[0].RoomName)}/audio.ogg`,
        });
        assert.equal(audioStarted.EgressID, 'eg-world-audio-1');
        assert.equal(sdkCalls[0].opts.audioOnly, true);

        const trackStarted = await egressService.StartTrackRecording({
            RoomName: EGRESS_RECORDING_REGISTRATION_WORLD.interactions[0].RoomName,
            TrackID: 'TR_world_caller_1',
            Storage: s3Sink,
            Filepath: `${RecordingKeySegment(EGRESS_RECORDING_REGISTRATION_WORLD.interactions[0].RoomName)}/tracks/TR_world_caller_1.ogg`,
            DisableManifest: true,
        });
        assert.equal(trackStarted.TrackID, 'TR_world_caller_1');
        assert.equal(sdkCalls[1].output.disableManifest, true);
        recordAssertion('pure-livekit-egress-audio-and-track-verified');

        // 5. Canonical RegisterEgressRecordingFile + RegisterMeetingRecordingFile DB-backed end-to-end check
        const sinkProviderId = EGRESS_RECORDING_REGISTRATION_WORLD.storageProviders[0].ID;
        const canonicalProviderId = EGRESS_RECORDING_REGISTRATION_WORLD.storageProviders[1].ID;
        process.env.MJ_MEETING_RECORDING_STORAGE_PROVIDER = sinkProviderId;
        delete process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER;

        const uploadedPayloads = [];
        storageEngine.Config = async () => undefined;
        storageEngine.GetAccountsByProviderID = (id) => {
            if (String(id).toLowerCase() === sinkProviderId.toLowerCase()) return [{ ID: 'acct-world-sink' }];
            if (String(id).toLowerCase() === canonicalProviderId.toLowerCase()) return [{ ID: 'acct-world-canonical' }];
            return [];
        };
        storageEngine.GetDriver = async () => ({
            GetObject: async () => Buffer.from('world-ogg-bytes'),
        });
        storageEngine.UploadFile = async (opts) => {
            uploadedPayloads.push(opts);
            return { FileID: 'box-copied-1', StoragePath: `meeting-recordings/world/${opts.fileName}` };
        };

        const provider = makeDbBackedMetadataProvider(db, p, createdFileIds, createdConversationIds);

        // 5a. Audio-only registration into MJ: Files
        const audioReg = await RegisterEgressRecordingFile(
            {
                EgressID: 'eg-world-audio-1',
                RoomName: EGRESS_RECORDING_REGISTRATION_WORLD.interactions[0].RoomName,
                OutputLocation: 'call-egr-world-sip-1/audio.ogg',
                RecordingMode: 'AudioOnly',
            },
            supervisorUser,
            provider,
            { ConversationID: EGRESS_RECORDING_REGISTRATION_WORLD.conversations[0].ID }
        );
        assert.equal(audioReg.Success, true);
        assert.ok(audioReg.RecordingFileID);
        assert.equal(audioReg.ContentType, 'audio/ogg');

        // 5b. Per-track registration into MJ: Files (copy-to-canonical verified with audio/ogg)
        const trackReg = await RegisterEgressRecordingFile(
            {
                EgressID: 'eg-world-track-1',
                RoomName: EGRESS_RECORDING_REGISTRATION_WORLD.interactions[0].RoomName,
                OutputLocation: 'call-egr-world-sip-1/tracks/TR_world_caller_1.ogg',
                RecordingMode: 'PerTrack',
                TrackID: 'TR_world_caller_1',
            },
            agentUser,
            provider,
            { CanonicalStorageProviderID: canonicalProviderId }
        );
        assert.equal(trackReg.Success, true);
        assert.ok(trackReg.RecordingFileID);
        assert.equal(uploadedPayloads.length, 1);
        assert.equal(uploadedPayloads[0].mimeType, 'audio/ogg');

        // 5c. RegisterMeetingRecordingFile delegation for composite MP4 meeting recording
        const meetingReg = await RegisterMeetingRecordingFile(
            {
                EgressID: 'eg-world-mtg-1',
                RoomName: EGRESS_RECORDING_REGISTRATION_WORLD.interactions[2].RoomName,
                OutputLocation: 'mtg-egr-world-room-3/recording.mp4',
                RecordingMode: 'Composite',
            },
            agentUser,
            provider
        );
        assert.equal(meetingReg.Success, true);
        assert.ok(meetingReg.RecordingFileID);
        assert.equal(meetingReg.ConversationID, EGRESS_RECORDING_REGISTRATION_WORLD.conversations[1].ID);

        const persistedFiles = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'ContentType')} AS "ContentType", ${col(p, 'ProviderID')} AS "ProviderID" ` +
                `FROM ${tbl(p, 'File')} WHERE ${col(p, 'ID')} IN (${createdFileIds.map((id) => sqlLit(id)).join(',')})`
        );
        assert.equal(persistedFiles.length, 3);
        recordAssertion('canonical-egress-and-meeting-registration-db-verified');

        // 6. Adversarial checks: case-differing UUID equality (no copy), blank OutputLocation rejection, bad ContentType fallback
        const caseCopyCheck = await RegisterEgressRecordingFile(
            {
                EgressID: 'eg-world-case-1',
                RoomName: 'call-egr-world-sip-1',
                OutputLocation: 'call-egr-world-sip-1/case.ogg',
                RecordingMode: 'AudioOnly',
            },
            supervisorUser,
            provider,
            { CanonicalStorageProviderID: sinkProviderId.toUpperCase() }
        );
        assert.equal(caseCopyCheck.Success, true);
        assert.equal(uploadedPayloads.length, 1); // unchanged: no copy happened

        const blankReject = await RegisterEgressRecordingFile(
            { EgressID: 'eg-blank', RoomName: 'r1', OutputLocation: '  ' },
            supervisorUser,
            provider
        );
        assert.equal(blankReject.Success, false);
        assert.equal(ResolveRecordingContentType({ EgressID: 'e', RoomName: 'r', OutputLocation: 'x.mp4', RecordingMode: 'AudioOnly' }), 'audio/mp4');
        recordAssertion('adversarial-uuid-case-and-validation-verified');

        return {
            check: 'egress-recording-registration',
            platform: p,
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        storageEngine.Config = origConfig;
        storageEngine.GetAccountsByProviderID = origGetAccounts;
        storageEngine.GetDriver = origGetDriver;
        storageEngine.UploadFile = origUploadFile;
        if (prevSinkEnv === undefined) delete process.env.MJ_MEETING_RECORDING_STORAGE_PROVIDER;
        else process.env.MJ_MEETING_RECORDING_STORAGE_PROVIDER = prevSinkEnv;
        if (prevCanonEnv === undefined) delete process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER;
        else process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER = prevCanonEnv;
        await cleanup();
        await db.close();
    }
}
