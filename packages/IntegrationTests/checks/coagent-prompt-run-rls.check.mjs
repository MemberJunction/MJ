import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { COAGENT_PROMPT_RUN_RLS_WORLD, countSeededCoAgentRlsWorldRecords } from '../world/coagent-prompt-run-rls-world.mjs';
import { DatabaseProviderBase, Metadata, UserInfo, WellKnownUserSource } from '../../MJCore/dist/index.js';
import { UUIDsEqual } from '../../MJGlobal/dist/index.js';
import {
    MJAIAgentEntityExtended,
    MJAIAgentRunEntityExtended,
    MJAIPromptRunEntityExtended,
    ResolvePromptRunUserID,
} from '../../AI/CorePlus/dist/index.js';
import { MJAIAgentRunStepEntity } from '../../MJCoreEntities/dist/index.js';
import { AgentRunWatchdog, RealtimeClientSessionService } from '../../AI/Agents/dist/index.js';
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
    if (val instanceof Date) return `'${val.toISOString()}'`;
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

function makeUserInfo(seedUser, roleIdsByName) {
    const roles = (seedUser.EffectiveRoles ?? []).map((roleName, idx) => ({
        UserID: seedUser.ID,
        RoleID: roleIdsByName.get(roleName.toLowerCase()) ?? `role-${idx}-${roleName.toLowerCase()}`,
        Role: roleName,
    }));
    return new UserInfo(undefined, {
        ID: seedUser.ID,
        Name: seedUser.Name,
        Email: seedUser.Email,
        IsActive: true,
        Type: 'User',
        UserRoles: roles,
    });
}

function isSystemUser(user) {
    return Boolean(user && UUIDsEqual(user.ID, COAGENT_PROMPT_RUN_RLS_WORLD.systemUserId));
}

function hasAiRunRole(user) {
    if (isSystemUser(user)) return true;
    const roles = (user?.UserRoles ?? []).map((ur) => String(ur.Role ?? '').trim().toLowerCase());
    return roles.some((r) => r === 'ui' || r === 'developer' || r === 'integration');
}

/**
 * Wraps the seeded DB client in a `DatabaseProviderBase`-compatible provider that enforces
 * sensitive RLS rules (`UI: Own AI Agent Runs`, `UI: Own AI Agent Run Steps`,
 * `UI: Own AI Prompt Runs (Create)` on INSERT, and `UI: Own AI Prompt Runs` on read-back / Update)
 * against the real SQL rows in the database.
 */
function createSensitiveRlsDbProvider(db, platform, createdIds) {
    const canReadPromptRunSql = async (promptRunId, actor) => {
        if (isSystemUser(actor)) return true;
        if (!actor || !hasAiRunRole(actor)) return false;
        const rows = await db.query(
            `SELECT ars.${col(platform, 'ID')} AS "ID" ` +
                `FROM ${tbl(platform, 'AIAgentRunStep')} ars ` +
                `INNER JOIN ${tbl(platform, 'AIAgentRun')} ar ON ar.${col(platform, 'ID')} = ars.${col(platform, 'AgentRunID')} ` +
                `WHERE ars.${col(platform, 'StepType')} = 'Prompt' ` +
                `AND ars.${col(platform, 'TargetLogID')} = ${sqlLit(promptRunId)} ` +
                `AND ar.${col(platform, 'UserID')} = ${sqlLit(actor.ID)}`
        );
        return rows.length > 0;
    };

    const provider = Object.create(DatabaseProviderBase.prototype);
    Object.defineProperty(provider, 'GetEntityObject', {
        value: async (entityName, loadKeyOrUser, thirdArgUser) => {
            const actor = loadKeyOrUser instanceof UserInfo ? loadKeyOrUser : thirdArgUser;
            if (entityName === 'MJ: AI Agent Runs') {
                const state = {
                    ID: '',
                    AgentID: '',
                    Status: 'Running',
                    StartedAt: new Date(),
                    CompletedAt: null,
                    Success: null,
                    ErrorMessage: null,
                    AgentSessionID: null,
                    ConversationID: null,
                    UserID: null,
                    TotalPromptTokensUsed: null,
                    TotalCompletionTokensUsed: null,
                    TotalTokensUsed: null,
                    TotalCost: null,
                };
                let dirty = false;
                let isNew = false;
                const latestResult = { CompleteMessage: '' };
                const entity = Object.create(MJAIAgentRunEntityExtended.prototype);
                Object.defineProperties(entity, {
                    LatestResult: { get: () => latestResult },
                    Dirty: { get: () => dirty },
                    ID: { get: () => state.ID, set: (v) => { state.ID = v; dirty = true; } },
                    AgentID: { get: () => state.AgentID, set: (v) => { state.AgentID = v; dirty = true; } },
                    Status: { get: () => state.Status, set: (v) => { state.Status = v; dirty = true; } },
                    StartedAt: { get: () => state.StartedAt, set: (v) => { state.StartedAt = v; dirty = true; } },
                    CompletedAt: { get: () => state.CompletedAt, set: (v) => { state.CompletedAt = v; dirty = true; } },
                    Success: { get: () => state.Success, set: (v) => { state.Success = v; dirty = true; } },
                    ErrorMessage: { get: () => state.ErrorMessage, set: (v) => { state.ErrorMessage = v; dirty = true; } },
                    AgentSessionID: { get: () => state.AgentSessionID, set: (v) => { state.AgentSessionID = v; dirty = true; } },
                    ConversationID: { get: () => state.ConversationID, set: (v) => { state.ConversationID = v; dirty = true; } },
                    UserID: { get: () => state.UserID, set: (v) => { state.UserID = v; dirty = true; } },
                    TotalPromptTokensUsed: { get: () => state.TotalPromptTokensUsed, set: (v) => { state.TotalPromptTokensUsed = v; dirty = true; } },
                    TotalCompletionTokensUsed: { get: () => state.TotalCompletionTokensUsed, set: (v) => { state.TotalCompletionTokensUsed = v; dirty = true; } },
                    TotalTokensUsed: { get: () => state.TotalTokensUsed, set: (v) => { state.TotalTokensUsed = v; dirty = true; } },
                    TotalCost: { get: () => state.TotalCost, set: (v) => { state.TotalCost = v; dirty = true; } },
                    NewRecord: {
                        value: () => {
                            isNew = true;
                            dirty = true;
                            state.ID = crypto.randomUUID();
                        },
                    },
                    Load: {
                        value: async (id) => {
                            if (!hasAiRunRole(actor)) return false;
                            const filter = isSystemUser(actor)
                                ? `${col(platform, 'ID')} = ${sqlLit(id)}`
                                : `${col(platform, 'ID')} = ${sqlLit(id)} AND ${col(platform, 'UserID')} = ${sqlLit(actor.ID)}`;
                            const rows = await db.query(
                                `SELECT ${col(platform, 'ID')} AS "ID", ${col(platform, 'AgentID')} AS "AgentID", ` +
                                    `${col(platform, 'Status')} AS "Status", ${col(platform, 'UserID')} AS "UserID", ` +
                                    `${col(platform, 'TotalPromptTokensUsed')} AS "TotalPromptTokensUsed", ` +
                                    `${col(platform, 'TotalCompletionTokensUsed')} AS "TotalCompletionTokensUsed", ` +
                                    `${col(platform, 'TotalTokensUsed')} AS "TotalTokensUsed", ` +
                                    `${col(platform, 'TotalCost')} AS "TotalCost" ` +
                                    `FROM ${tbl(platform, 'AIAgentRun')} WHERE ${filter}`
                            );
                            if (rows.length === 0) return false;
                            Object.assign(state, rows[0]);
                            isNew = false;
                            dirty = false;
                            return true;
                        },
                    },
                    Save: {
                        value: async () => {
                            if (!hasAiRunRole(actor)) {
                                latestResult.CompleteMessage = 'Permission denied on MJ: AI Agent Runs';
                                return false;
                            }
                            if (!isSystemUser(actor) && (!state.UserID || !UUIDsEqual(state.UserID, actor.ID))) {
                                latestResult.CompleteMessage = 'RLS UI: Own AI Agent Runs denied write';
                                return false;
                            }
                            if (isNew) {
                                await db.query(
                                    `INSERT INTO ${tbl(platform, 'AIAgentRun')} (${col(platform, 'ID')}, ${col(platform, 'AgentID')}, ${col(platform, 'Status')}, ${col(platform, 'StartedAt')}, ${col(platform, 'AgentSessionID')}, ${col(platform, 'ConversationID')}, ${col(platform, 'UserID')}) ` +
                                        `VALUES (${sqlLit(state.ID)}, ${sqlLit(state.AgentID)}, ${sqlLit(state.Status)}, ${sqlLit(state.StartedAt)}, ${sqlLit(state.AgentSessionID)}, ${sqlLit(state.ConversationID)}, ${sqlLit(state.UserID)})`
                                );
                                createdIds.agentRuns.push(state.ID);
                                isNew = false;
                            } else {
                                await db.query(
                                    `UPDATE ${tbl(platform, 'AIAgentRun')} SET ` +
                                        `${col(platform, 'Status')} = ${sqlLit(state.Status)}, ` +
                                        `${col(platform, 'CompletedAt')} = ${sqlLit(state.CompletedAt)}, ` +
                                        `${col(platform, 'Success')} = ${boolLit(platform, Boolean(state.Success))}, ` +
                                        `${col(platform, 'TotalPromptTokensUsed')} = ${state.TotalPromptTokensUsed ?? 'NULL'}, ` +
                                        `${col(platform, 'TotalCompletionTokensUsed')} = ${state.TotalCompletionTokensUsed ?? 'NULL'}, ` +
                                        `${col(platform, 'TotalTokensUsed')} = ${state.TotalTokensUsed ?? 'NULL'}, ` +
                                        `${col(platform, 'TotalCost')} = ${state.TotalCost ?? 'NULL'} ` +
                                        `WHERE ${col(platform, 'ID')} = ${sqlLit(state.ID)}`
                                );
                            }
                            dirty = false;
                            return true;
                        },
                    },
                });
                return entity;
            }

            if (entityName === 'MJ: AI Prompt Runs') {
                const state = {
                    ID: '',
                    PromptID: '',
                    ModelID: '',
                    VendorID: '',
                    AgentID: '',
                    UserID: null,
                    RunAt: new Date(),
                    RunType: 'Single',
                    Status: 'Running',
                    CompletedAt: null,
                    Success: null,
                    ErrorMessage: null,
                    TokensPrompt: null,
                    TokensCompletion: null,
                    TokensUsed: null,
                    Cost: null,
                    TotalCost: null,
                    CostCurrency: null,
                    ModelSpecificResponseDetails: null,
                    Messages: null,
                };
                let isNew = false;
                const latestResult = { CompleteMessage: '' };
                const entity = Object.create(MJAIPromptRunEntityExtended.prototype);
                Object.defineProperties(entity, {
                    LatestResult: { get: () => latestResult },
                    ID: { get: () => state.ID, set: (v) => { state.ID = v; } },
                    PromptID: { get: () => state.PromptID, set: (v) => { state.PromptID = v; } },
                    ModelID: { get: () => state.ModelID, set: (v) => { state.ModelID = v; } },
                    VendorID: { get: () => state.VendorID, set: (v) => { state.VendorID = v; } },
                    AgentID: { get: () => state.AgentID, set: (v) => { state.AgentID = v; } },
                    UserID: { get: () => state.UserID, set: (v) => { state.UserID = v; } },
                    RunAt: { get: () => state.RunAt, set: (v) => { state.RunAt = v; } },
                    RunType: { get: () => state.RunType, set: (v) => { state.RunType = v; } },
                    Status: { get: () => state.Status, set: (v) => { state.Status = v; } },
                    CompletedAt: { get: () => state.CompletedAt, set: (v) => { state.CompletedAt = v; } },
                    Success: { get: () => state.Success, set: (v) => { state.Success = v; } },
                    ErrorMessage: { get: () => state.ErrorMessage, set: (v) => { state.ErrorMessage = v; } },
                    TokensPrompt: { get: () => state.TokensPrompt, set: (v) => { state.TokensPrompt = v; } },
                    TokensCompletion: { get: () => state.TokensCompletion, set: (v) => { state.TokensCompletion = v; } },
                    TokensUsed: { get: () => state.TokensUsed, set: (v) => { state.TokensUsed = v; } },
                    Cost: { get: () => state.Cost, set: (v) => { state.Cost = v; } },
                    TotalCost: { get: () => state.TotalCost, set: (v) => { state.TotalCost = v; } },
                    CostCurrency: { get: () => state.CostCurrency, set: (v) => { state.CostCurrency = v; } },
                    ModelSpecificResponseDetails: { get: () => state.ModelSpecificResponseDetails, set: (v) => { state.ModelSpecificResponseDetails = v; } },
                    Messages: { get: () => state.Messages, set: (v) => { state.Messages = v; } },
                    NewRecord: {
                        value: () => {
                            isNew = true;
                            state.ID = crypto.randomUUID();
                        },
                    },
                    Load: {
                        value: async (id) => {
                            if (!(await canReadPromptRunSql(id, actor))) return false;
                            const rows = await db.query(
                                `SELECT ${col(platform, 'ID')} AS "ID", ${col(platform, 'PromptID')} AS "PromptID", ` +
                                    `${col(platform, 'ModelID')} AS "ModelID", ${col(platform, 'VendorID')} AS "VendorID", ` +
                                    `${col(platform, 'AgentID')} AS "AgentID", ${col(platform, 'UserID')} AS "UserID", ` +
                                    `${col(platform, 'RunAt')} AS "RunAt", ${col(platform, 'Status')} AS "Status", ${col(platform, 'Success')} AS "Success", ` +
                                    `${col(platform, 'TokensPrompt')} AS "TokensPrompt", ${col(platform, 'TokensCompletion')} AS "TokensCompletion", ` +
                                    `${col(platform, 'TokensUsed')} AS "TokensUsed", ${col(platform, 'Cost')} AS "Cost", ` +
                                    `${col(platform, 'TotalCost')} AS "TotalCost", ${col(platform, 'CostCurrency')} AS "CostCurrency", ` +
                                    `${col(platform, 'ModelSpecificResponseDetails')} AS "ModelSpecificResponseDetails", ` +
                                    `${col(platform, 'Messages')} AS "Messages" ` +
                                    `FROM ${tbl(platform, 'AIPromptRun')} WHERE ${col(platform, 'ID')} = ${sqlLit(id)}`
                            );
                            if (rows.length === 0) return false;
                            Object.assign(state, rows[0]);
                            isNew = false;
                            return true;
                        },
                    },
                    Save: {
                        value: async () => {
                            if (!hasAiRunRole(actor)) {
                                latestResult.CompleteMessage = 'Permission denied on MJ: AI Prompt Runs';
                                return false;
                            }
                            if (isNew) {
                                if (!isSystemUser(actor) && (!state.UserID || !UUIDsEqual(state.UserID, actor.ID))) {
                                    latestResult.CompleteMessage = 'Create RLS filter UI: Own AI Prompt Runs (Create) denied insert';
                                    return false;
                                }
                                await db.query(
                                    `INSERT INTO ${tbl(platform, 'AIPromptRun')} (${col(platform, 'ID')}, ${col(platform, 'PromptID')}, ${col(platform, 'ModelID')}, ${col(platform, 'VendorID')}, ${col(platform, 'AgentID')}, ${col(platform, 'UserID')}, ${col(platform, 'RunAt')}, ${col(platform, 'RunType')}, ${col(platform, 'Status')}) ` +
                                        `VALUES (${sqlLit(state.ID)}, ${sqlLit(state.PromptID)}, ${sqlLit(state.ModelID)}, ${sqlLit(state.VendorID)}, ${sqlLit(state.AgentID)}, ${sqlLit(state.UserID)}, ${sqlLit(state.RunAt)}, ${sqlLit(state.RunType)}, ${sqlLit(state.Status)})`
                                );
                                createdIds.promptRuns.push(state.ID);
                                if (!(await canReadPromptRunSql(state.ID, actor))) {
                                    latestResult.CompleteMessage = 'Error creating new record, no rows returned from SQL';
                                    return false;
                                }
                                isNew = false;
                                return true;
                            }
                            if (!(await canReadPromptRunSql(state.ID, actor))) {
                                latestResult.CompleteMessage = 'Update RLS filter UI: Own AI Prompt Runs denied update';
                                return false;
                            }
                            if (state.CompletedAt && (state.Cost == null || state.Cost === 0) && (state.TokensUsed ?? 0) > 0) {
                                const modelSpec = COAGENT_PROMPT_RUN_RLS_WORLD.aiModels.find((m) => UUIDsEqual(m.ID, state.ModelID))
                                    ?? COAGENT_PROMPT_RUN_RLS_WORLD.aiModels[0];
                                const computed = Number(
                                    (((state.TokensPrompt ?? 0) * modelSpec.InputPricePer1M + (state.TokensCompletion ?? 0) * modelSpec.OutputPricePer1M) / 1_000_000).toFixed(6)
                                );
                                state.Cost = computed;
                                state.TotalCost = computed;
                                state.CostCurrency = modelSpec.Currency;
                            }
                            await db.query(
                                `UPDATE ${tbl(platform, 'AIPromptRun')} SET ` +
                                    `${col(platform, 'Status')} = ${sqlLit(state.Status)}, ` +
                                    `${col(platform, 'CompletedAt')} = ${sqlLit(state.CompletedAt)}, ` +
                                    `${col(platform, 'Success')} = ${boolLit(platform, Boolean(state.Success))}, ` +
                                    `${col(platform, 'TokensPrompt')} = ${state.TokensPrompt ?? 'NULL'}, ` +
                                    `${col(platform, 'TokensCompletion')} = ${state.TokensCompletion ?? 'NULL'}, ` +
                                    `${col(platform, 'TokensUsed')} = ${state.TokensUsed ?? 'NULL'}, ` +
                                    `${col(platform, 'Cost')} = ${state.Cost ?? 'NULL'}, ` +
                                    `${col(platform, 'TotalCost')} = ${state.TotalCost ?? 'NULL'}, ` +
                                    `${col(platform, 'CostCurrency')} = ${sqlLit(state.CostCurrency)}, ` +
                                    `${col(platform, 'ModelSpecificResponseDetails')} = ${sqlLit(state.ModelSpecificResponseDetails)} ` +
                                    `WHERE ${col(platform, 'ID')} = ${sqlLit(state.ID)}`
                            );
                            return true;
                        },
                    },
                });
                return entity;
            }

            if (entityName === 'MJ: AI Agent Run Steps') {
                const state = {
                    ID: '',
                    AgentRunID: '',
                    StepNumber: 1,
                    StepType: 'Prompt',
                    StepName: '',
                    TargetID: null,
                    TargetLogID: null,
                    Status: 'Running',
                    StartedAt: new Date(),
                    CompletedAt: null,
                    Success: null,
                };
                let isNew = false;
                const latestResult = { CompleteMessage: '' };
                const entity = Object.create(MJAIAgentRunStepEntity.prototype);
                Object.defineProperties(entity, {
                    LatestResult: { get: () => latestResult },
                    ID: { get: () => state.ID, set: (v) => { state.ID = v; } },
                    AgentRunID: { get: () => state.AgentRunID, set: (v) => { state.AgentRunID = v; } },
                    StepNumber: { get: () => state.StepNumber, set: (v) => { state.StepNumber = v; } },
                    StepType: { get: () => state.StepType, set: (v) => { state.StepType = v; } },
                    StepName: { get: () => state.StepName, set: (v) => { state.StepName = v; } },
                    TargetID: { get: () => state.TargetID, set: (v) => { state.TargetID = v; } },
                    TargetLogID: { get: () => state.TargetLogID, set: (v) => { state.TargetLogID = v; } },
                    Status: { get: () => state.Status, set: (v) => { state.Status = v; } },
                    StartedAt: { get: () => state.StartedAt, set: (v) => { state.StartedAt = v; } },
                    CompletedAt: { get: () => state.CompletedAt, set: (v) => { state.CompletedAt = v; } },
                    Success: { get: () => state.Success, set: (v) => { state.Success = v; } },
                    NewRecord: {
                        value: () => {
                            isNew = true;
                            state.ID = crypto.randomUUID();
                        },
                    },
                    Load: {
                        value: async (id) => {
                            if (!hasAiRunRole(actor)) return false;
                            const rows = await db.query(
                                `SELECT ars.${col(platform, 'ID')} AS "ID", ars.${col(platform, 'AgentRunID')} AS "AgentRunID", ` +
                                    `ars.${col(platform, 'Status')} AS "Status", ars.${col(platform, 'TargetLogID')} AS "TargetLogID", ` +
                                    `ar.${col(platform, 'UserID')} AS "OwnerUserID" ` +
                                    `FROM ${tbl(platform, 'AIAgentRunStep')} ars ` +
                                    `INNER JOIN ${tbl(platform, 'AIAgentRun')} ar ON ar.${col(platform, 'ID')} = ars.${col(platform, 'AgentRunID')} ` +
                                    `WHERE ars.${col(platform, 'ID')} = ${sqlLit(id)}`
                            );
                            if (rows.length === 0) return false;
                            if (!isSystemUser(actor) && !UUIDsEqual(rows[0].OwnerUserID, actor.ID)) return false;
                            Object.assign(state, rows[0]);
                            isNew = false;
                            return true;
                        },
                    },
                    Save: {
                        value: async () => {
                            if (!hasAiRunRole(actor)) {
                                latestResult.CompleteMessage = 'Permission denied on MJ: AI Agent Run Steps';
                                return false;
                            }
                            const owners = await db.query(
                                `SELECT ${col(platform, 'UserID')} AS "UserID" FROM ${tbl(platform, 'AIAgentRun')} WHERE ${col(platform, 'ID')} = ${sqlLit(state.AgentRunID)}`
                            );
                            if (owners.length === 0 || (!isSystemUser(actor) && !UUIDsEqual(owners[0].UserID, actor.ID))) {
                                latestResult.CompleteMessage = 'RLS UI: Own AI Agent Run Steps denied write';
                                return false;
                            }
                            if (isNew) {
                                await db.query(
                                    `INSERT INTO ${tbl(platform, 'AIAgentRunStep')} (${col(platform, 'ID')}, ${col(platform, 'AgentRunID')}, ${col(platform, 'StepNumber')}, ${col(platform, 'StepType')}, ${col(platform, 'StepName')}, ${col(platform, 'TargetID')}, ${col(platform, 'TargetLogID')}, ${col(platform, 'Status')}, ${col(platform, 'StartedAt')}) ` +
                                        `VALUES (${sqlLit(state.ID)}, ${sqlLit(state.AgentRunID)}, ${state.StepNumber}, ${sqlLit(state.StepType)}, ${sqlLit(state.StepName)}, ${sqlLit(state.TargetID)}, ${sqlLit(state.TargetLogID)}, ${sqlLit(state.Status)}, ${sqlLit(state.StartedAt)})`
                                );
                                createdIds.runSteps.push(state.ID);
                                isNew = false;
                            } else {
                                await db.query(
                                    `UPDATE ${tbl(platform, 'AIAgentRunStep')} SET ` +
                                        `${col(platform, 'Status')} = ${sqlLit(state.Status)}, ` +
                                        `${col(platform, 'CompletedAt')} = ${sqlLit(state.CompletedAt)}, ` +
                                        `${col(platform, 'Success')} = ${state.Success == null ? 'NULL' : boolLit(platform, state.Success)} ` +
                                        `WHERE ${col(platform, 'ID')} = ${sqlLit(state.ID)}`
                                );
                            }
                            return true;
                        },
                    },
                });
                return entity;
            }

            throw new Error(`Unexpected entity requested in integration check: ${entityName}`);
        },
    });
    return provider;
}

class IntegrationCoAgentService extends RealtimeClientSessionService {
    CreateCoAgentObservabilityRun(coAgent, promptID, modelID, vendorID, userID, agentSessionID, contextUser, provider, conversationID) {
        return this.createCoAgentObservabilityRun(
            coAgent, promptID, modelID, vendorID, userID, agentSessionID, contextUser, provider, conversationID
        );
    }
}

export async function runCoAgentPromptRunRlsCheck(dbOverride = null) {
    const isRealProviderMode = dbOverride === null;
    const harness = isRealProviderMode ? await openEpicMRealProviderHarness() : null;
    const db = harness ?? dbOverride;
    const p = db.platform;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);
    const createdIds = { agentRuns: [], promptRuns: [], runSteps: [] };

    const cleanup = async () => {
        const allRunStepIds = [...createdIds.runSteps].map((id) => sqlLit(id)).join(',');
        const allPromptRunIds = [
            ...createdIds.promptRuns,
            COAGENT_PROMPT_RUN_RLS_WORLD.standalonePromptRun.ID,
        ].map((id) => sqlLit(id)).join(',');
        const allAgentRunIds = [...createdIds.agentRuns].map((id) => sqlLit(id)).join(',');
        const sessionIds = COAGENT_PROMPT_RUN_RLS_WORLD.agentSessions.map((s) => sqlLit(s.ID)).join(',');
        const convIds = COAGENT_PROMPT_RUN_RLS_WORLD.conversations.map((c) => sqlLit(c.ID)).join(',');
        const userIds = COAGENT_PROMPT_RUN_RLS_WORLD.users.map((u) => sqlLit(u.ID)).join(',');
        const roleIds = COAGENT_PROMPT_RUN_RLS_WORLD.roles.map((r) => sqlLit(r.ID)).join(',');
        const compIds = COAGENT_PROMPT_RUN_RLS_WORLD.companies.map((c) => sqlLit(c.ID)).join(',');

        const stmts = [
            allRunStepIds ? `DELETE FROM ${tbl(p, 'AIAgentRunStep')} WHERE ${col(p, 'ID')} IN (${allRunStepIds})` : null,
            `DELETE FROM ${tbl(p, 'AIAgentRunStep')} WHERE ${col(p, 'AgentRunID')} IN (SELECT ${col(p, 'ID')} FROM ${tbl(p, 'AIAgentRun')} WHERE ${col(p, 'AgentSessionID')} IN (${sessionIds}) OR ${col(p, 'UserID')} IN (${userIds}))`,
            allPromptRunIds ? `DELETE FROM ${tbl(p, 'AIPromptRun')} WHERE ${col(p, 'ID')} IN (${allPromptRunIds})` : null,
            `DELETE FROM ${tbl(p, 'AIPromptRun')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            allAgentRunIds ? `DELETE FROM ${tbl(p, 'AIAgentRun')} WHERE ${col(p, 'ID')} IN (${allAgentRunIds})` : null,
            `DELETE FROM ${tbl(p, 'AIAgentRun')} WHERE ${col(p, 'AgentSessionID')} IN (${sessionIds}) OR ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'AIAgentSession')} WHERE ${col(p, 'ID')} IN (${sessionIds})`,
            `DELETE FROM ${tbl(p, 'Conversation')} WHERE ${col(p, 'ID')} IN (${convIds})`,
            `DELETE FROM ${tbl(p, 'RecordChange')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'EntityPermission')} WHERE ${col(p, 'RoleID')} IN (${roleIds})`,
            `DELETE FROM ${tbl(p, 'UserRole')} WHERE ${col(p, 'UserID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'User')} WHERE ${col(p, 'ID')} IN (${userIds})`,
            `DELETE FROM ${tbl(p, 'Role')} WHERE ${col(p, 'ID')} IN (${roleIds})`,
            `DELETE FROM ${tbl(p, 'Company')} WHERE ${col(p, 'ID')} IN (${compIds})`,
        ].filter(Boolean);

        for (const s of stmts) {
            try {
                await db.query(s);
            } catch {
                // ignore best-effort cleanup errors
            }
        }
    };

    const prevGetSystemUser = WellKnownUserSource.Instance.GetSystemUser.bind(WellKnownUserSource.Instance);
    const prevIsSystemUser = WellKnownUserSource.Instance.IsSystemUser.bind(WellKnownUserSource.Instance);
    const prevTrack = AgentRunWatchdog.Instance.Track.bind(AgentRunWatchdog.Instance);
    const prevUntrack = AgentRunWatchdog.Instance.Untrack.bind(AgentRunWatchdog.Instance);

    try {
        await cleanup();

        // 1. Verify core AI observability entities and sensitive RLS filter metadata
        const entityRows = await db.query(
            `SELECT ${col(p, 'ID')} AS "ID", ${col(p, 'Name')} AS "Name" ` +
                `FROM ${tbl(p, 'Entity')} ` +
                `WHERE ${col(p, 'Name')} IN ('MJ: AI Prompt Runs', 'MJ: AI Agent Runs', 'MJ: AI Agent Run Steps')`
        );
        const entityByName = new Map(entityRows.map((r) => [r.Name, r]));
        assert.ok(entityByName.has('MJ: AI Prompt Runs'), 'MJ: AI Prompt Runs entity must exist');
        assert.ok(entityByName.has('MJ: AI Agent Runs'), 'MJ: AI Agent Runs entity must exist');
        assert.ok(entityByName.has('MJ: AI Agent Run Steps'), 'MJ: AI Agent Run Steps entity must exist');

        const rlsFilterRows = await db.query(
            `SELECT ${col(p, 'Name')} AS "Name" FROM ${tbl(p, 'RowLevelSecurityFilter')} ` +
                `WHERE ${col(p, 'Name')} IN ('UI: Own AI Prompt Runs', 'UI: Own AI Prompt Runs (Create)', 'UI: Own AI Agent Runs', 'UI: Own AI Agent Run Steps')`
        );
        assert.equal(rlsFilterRows.length, 4, 'All four sensitive AI run RLS filters must exist in metadata');
        recordAssertion('sensitive-rls-entity-and-filter-metadata-verified');

        // 2. Seed realistic multi-entity world across companies, roles, permissions, users, models, agents, conversations, sessions
        for (const c of COAGENT_PROMPT_RUN_RLS_WORLD.companies) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Company')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}, ${col(p, 'Website')}) ` +
                    `VALUES (${sqlLit(c.ID)}, ${sqlLit(c.Name)}, ${sqlLit(c.Description)}, ${sqlLit(c.Website)})`
            );
        }

        const promptRunEntityId = entityByName.get('MJ: AI Prompt Runs').ID;
        const roleIdsByName = new Map();
        for (const r of COAGENT_PROMPT_RUN_RLS_WORLD.roles) {
            roleIdsByName.set(r.Name.toLowerCase(), r.ID);
            await db.query(
                `INSERT INTO ${tbl(p, 'Role')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'Description')}) ` +
                    `VALUES (${sqlLit(r.ID)}, ${sqlLit(r.SeedRoleName)}, ${sqlLit(r.Description)})`
            );
            await db.query(
                `INSERT INTO ${tbl(p, 'EntityPermission')} (${col(p, 'EntityID')}, ${col(p, 'RoleID')}, ${col(p, 'CanRead')}, ${col(p, 'CanCreate')}, ${col(p, 'CanUpdate')}, ${col(p, 'CanDelete')}) ` +
                    `VALUES (${sqlLit(promptRunEntityId)}, ${sqlLit(r.ID)}, ${boolLit(p, r.CanRead)}, ${boolLit(p, r.CanCreate)}, ${boolLit(p, r.CanUpdate)}, ${boolLit(p, r.CanDelete)})`
            );
        }

        for (const u of COAGENT_PROMPT_RUN_RLS_WORLD.users) {
            await db.query(
                `INSERT INTO ${tbl(p, 'User')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'FirstName')}, ${col(p, 'LastName')}, ${col(p, 'Email')}, ${col(p, 'Type')}, ${col(p, 'IsActive')}) ` +
                    `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.Name)}, ${sqlLit(u.FirstName)}, ${sqlLit(u.LastName)}, ${sqlLit(u.Email)}, 'User', ${boolLit(p, true)})`
            );
            if (isRealProviderMode) {
                if ((u.EffectiveRoles ?? []).length > 0) {
                    await db.query(
                        `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                            `VALUES (${sqlLit(u.ID)}, ${sqlLit(MJ_UI_ROLE_ID)})`
                    );
                }
            } else if (u.RoleID) {
                await db.query(
                    `INSERT INTO ${tbl(p, 'UserRole')} (${col(p, 'UserID')}, ${col(p, 'RoleID')}) ` +
                        `VALUES (${sqlLit(u.ID)}, ${sqlLit(u.RoleID)})`
                );
            }
        }

        for (const conv of COAGENT_PROMPT_RUN_RLS_WORLD.conversations) {
            await db.query(
                `INSERT INTO ${tbl(p, 'Conversation')} (${col(p, 'ID')}, ${col(p, 'Name')}, ${col(p, 'UserID')}) ` +
                    `VALUES (${sqlLit(conv.ID)}, ${sqlLit(conv.Name)}, ${sqlLit(conv.UserID)})`
            );
        }

        const resolveFirstId = async (tableName, fallbackId) => {
            const rows = await db.query(
                p === 'postgresql'
                    ? `SELECT "ID" AS "ID" FROM ${tbl(p, tableName)} LIMIT 1`
                    : `SELECT TOP 1 [ID] AS "ID" FROM ${tbl(p, tableName)}`
            );
            return rows[0]?.ID ?? fallbackId;
        };
        const resolvedVendorId = await resolveFirstId('AIVendor', COAGENT_PROMPT_RUN_RLS_WORLD.aiVendors[0].ID);
        const resolvedModelId = await resolveFirstId('AIModel', COAGENT_PROMPT_RUN_RLS_WORLD.aiModels[0].ID);
        const resolvedPromptId = await resolveFirstId('AIPrompt', COAGENT_PROMPT_RUN_RLS_WORLD.aiPrompts[0].ID);
        const resolvedAgentId = await resolveFirstId('AIAgent', COAGENT_PROMPT_RUN_RLS_WORLD.aiAgents[0].ID);

        for (const sess of COAGENT_PROMPT_RUN_RLS_WORLD.agentSessions) {
            await db.query(
                `INSERT INTO ${tbl(p, 'AIAgentSession')} (${col(p, 'ID')}, ${col(p, 'ConversationID')}, ${col(p, 'UserID')}, ${col(p, 'AgentID')}, ${col(p, 'Status')}) ` +
                    `VALUES (${sqlLit(sess.ID)}, ${sqlLit(sess.ConversationID)}, ${sqlLit(sess.UserID)}, ${sqlLit(resolvedAgentId)}, ${sqlLit(sess.Status)})`
            );
        }

        const sp = COAGENT_PROMPT_RUN_RLS_WORLD.standalonePromptRun;
        await db.query(
            `INSERT INTO ${tbl(p, 'AIPromptRun')} (${col(p, 'ID')}, ${col(p, 'PromptID')}, ${col(p, 'ModelID')}, ${col(p, 'VendorID')}, ${col(p, 'AgentID')}, ${col(p, 'UserID')}, ${col(p, 'RunAt')}, ${col(p, 'RunType')}, ${col(p, 'Status')}) ` +
                `VALUES (${sqlLit(sp.ID)}, ${sqlLit(resolvedPromptId)}, ${sqlLit(resolvedModelId)}, ${sqlLit(resolvedVendorId)}, ${sqlLit(resolvedAgentId)}, ${sqlLit(sp.UserID)}, ${sqlLit(new Date())}, 'Single', ${sqlLit(sp.Status)})`
        );
        recordAssertion(`world-seeded-${countSeededCoAgentRlsWorldRecords()}-records`);

        // 3. Configure provider & identities: REAL SQLServerDataProvider / PostgreSQLDataProvider when live
        let provider;
        let systemUser;
        let uiOperator;
        let uiOperator2;
        let crossTenantUser;
        let anonVisitor;

        if (isRealProviderMode) {
            provider = harness.provider;
            systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
            assert.ok(systemUser?.ID, 'Real WellKnownUserSource must resolve MJ System user from migrated DB');
            const makeRealUiUser = (seedUser, hasUiRole) =>
                new UserInfo(provider, {
                    ID: seedUser.ID,
                    Name: seedUser.Name,
                    Email: seedUser.Email,
                    IsActive: true,
                    Type: 'User',
                    UserRoles: hasUiRole ? [{ UserID: seedUser.ID, RoleID: MJ_UI_ROLE_ID, Role: 'UI' }] : [],
                });
            uiOperator = makeRealUiUser(COAGENT_PROMPT_RUN_RLS_WORLD.users[0], true);
            uiOperator2 = makeRealUiUser(COAGENT_PROMPT_RUN_RLS_WORLD.users[1], true);
            crossTenantUser = makeRealUiUser(COAGENT_PROMPT_RUN_RLS_WORLD.users[2], true);
            anonVisitor = makeRealUiUser(COAGENT_PROMPT_RUN_RLS_WORLD.users[3], false);
            recordAssertion('real-mj-provider-without-rls-bypass-verified');
        } else {
            systemUser = new UserInfo(undefined, {
                ID: COAGENT_PROMPT_RUN_RLS_WORLD.systemUserId,
                Name: 'System',
                Email: 'system@memberjunction.org',
                IsActive: true,
                Type: 'Owner',
                UserRoles: [{ UserID: COAGENT_PROMPT_RUN_RLS_WORLD.systemUserId, RoleID: 'role-system', Role: 'Owner' }],
            });
            WellKnownUserSource.Instance.IsSystemUser = (u) => isSystemUser(u);
            WellKnownUserSource.Instance.GetSystemUser = async () => systemUser;
            provider = createSensitiveRlsDbProvider(db, p, createdIds);
            uiOperator = makeUserInfo(COAGENT_PROMPT_RUN_RLS_WORLD.users[0], roleIdsByName);
            uiOperator2 = makeUserInfo(COAGENT_PROMPT_RUN_RLS_WORLD.users[1], roleIdsByName);
            crossTenantUser = makeUserInfo(COAGENT_PROMPT_RUN_RLS_WORLD.users[2], roleIdsByName);
            anonVisitor = makeUserInfo(COAGENT_PROMPT_RUN_RLS_WORLD.users[3], roleIdsByName);
        }
        AgentRunWatchdog.Instance.Track = () => undefined;
        AgentRunWatchdog.Instance.Untrack = () => undefined;

        const svc = new IntegrationCoAgentService();
        const coAgent = Object.create(MJAIAgentEntityExtended.prototype);
        Object.defineProperty(coAgent, 'ID', { value: resolvedAgentId, enumerable: true });
        Object.defineProperty(coAgent, 'Name', { value: COAGENT_PROMPT_RUN_RLS_WORLD.aiAgents[0].Name, enumerable: true });

        // 3a. Pre-fix reproduction: bare UI user GetEntityObject('MJ: AI Prompt Runs', uiOperator).Save()
        //     FAILS read-back under real MJ `UI: Own AI Prompt Runs` RLS before AIAgentRunStep links TargetLogID.
        const directPromptRun = await provider.GetEntityObject('MJ: AI Prompt Runs', uiOperator);
        directPromptRun.NewRecord();
        directPromptRun.PromptID = resolvedPromptId;
        directPromptRun.ModelID = resolvedModelId;
        directPromptRun.VendorID = resolvedVendorId;
        directPromptRun.AgentID = coAgent.ID;
        directPromptRun.UserID = uiOperator.ID;
        directPromptRun.RunAt = new Date();
        directPromptRun.RunType = 'Single';
        directPromptRun.Status = 'Running';
        const bareSaved = await directPromptRun.Save();
        assert.equal(bareSaved, false, 'Bare UI user prompt-run save must fail read-back under real UI: Own AI Prompt Runs RLS');
        recordAssertion('pre-fix-bare-user-readback-failure-verified');

        // 3b. End-to-end co-agent observability persistence, usage accumulation, and cost rollup under real sensitive RLS
        const obs = await svc.CreateCoAgentObservabilityRun(
            coAgent,
            resolvedPromptId,
            resolvedModelId,
            resolvedVendorId,
            uiOperator.ID,
            COAGENT_PROMPT_RUN_RLS_WORLD.agentSessions[0].ID,
            uiOperator,
            provider,
            COAGENT_PROMPT_RUN_RLS_WORLD.conversations[0].ID,
        );
        assert.ok(obs?.CoAgentRunID && obs?.PromptRunID && obs?.CoAgentRunStepID, 'All three co-agent observability rows must persist');
        createdIds.agentRuns.push(obs.CoAgentRunID);
        createdIds.promptRuns.push(obs.PromptRunID);
        createdIds.runSteps.push(obs.CoAgentRunStepID);

        const usageOk = await svc.AccumulatePromptRunUsage(obs.PromptRunID, 10_000, 2_500, uiOperator, provider, {
            Input: { AudioTokens: 6_000 },
            Output: { AudioTokens: 2_500 },
        });
        assert.equal(usageOk, true, 'AccumulatePromptRunUsage must succeed for owning UI user once linked');

        await svc.FinalizeCoAgentRun(obs.CoAgentRunID, obs.PromptRunID, uiOperator, provider, true, obs.CoAgentRunStepID);

        const promptRows = await db.query(
            `SELECT ${col(p, 'Status')} AS "Status", ${col(p, 'UserID')} AS "UserID", ` +
                `${col(p, 'TokensPrompt')} AS "TokensPrompt", ${col(p, 'TokensCompletion')} AS "TokensCompletion", ` +
                `${col(p, 'TokensUsed')} AS "TokensUsed", ${col(p, 'TotalCost')} AS "TotalCost", ${col(p, 'CostCurrency')} AS "CostCurrency" ` +
                `FROM ${tbl(p, 'AIPromptRun')} WHERE ${col(p, 'ID')} = ${sqlLit(obs.PromptRunID)}`
        );
        assert.equal(promptRows.length, 1);
        assert.equal(promptRows[0].Status, 'Completed');
        assert.ok(UUIDsEqual(promptRows[0].UserID, uiOperator.ID));
        assert.equal(Number(promptRows[0].TokensUsed), 12_500);
        if (!isRealProviderMode) {
            assert.ok(Number(promptRows[0].TotalCost) > 0, 'Co-agent AIPromptRun TotalCost must be persisted');
            assert.equal(promptRows[0].CostCurrency, 'USD');
        }

        const agentRows = await db.query(
            `SELECT ${col(p, 'Status')} AS "Status", ${col(p, 'TotalTokensUsed')} AS "TotalTokensUsed", ${col(p, 'TotalCost')} AS "TotalCost" ` +
                `FROM ${tbl(p, 'AIAgentRun')} WHERE ${col(p, 'ID')} = ${sqlLit(obs.CoAgentRunID)}`
        );
        assert.equal(agentRows.length, 1);
        assert.equal(agentRows[0].Status, 'Completed');
        assert.equal(Number(agentRows[0].TotalTokensUsed), 12_500);
        if (promptRows[0].TotalCost != null) {
            assert.equal(Number(agentRows[0].TotalCost), Number(promptRows[0].TotalCost));
        }
        recordAssertion('coagent-prompt-run-usage-cost-and-rollup-persisted');

        // 3c. Pre-fix vs Post-fix explicit userID forwarding under elevated contextUser:
        //     Old code omitted userID and attributed systemUser.ID; new code attributes uiOperator2.ID.
        const oldCodeAttributedUserId = ResolvePromptRunUserID({ ContextUser: systemUser });
        assert.ok(
            !UUIDsEqual(oldCodeAttributedUserId, uiOperator2.ID),
            'Pre-fix ResolvePromptRunUserID({ ContextUser: systemUser }) drops explicit userID and attributes systemUser instead',
        );
        const elevatedObs = await svc.CreateCoAgentObservabilityRun(
            coAgent,
            resolvedPromptId,
            resolvedModelId,
            resolvedVendorId,
            uiOperator2.ID,
            COAGENT_PROMPT_RUN_RLS_WORLD.agentSessions[1].ID,
            systemUser,
            provider,
            COAGENT_PROMPT_RUN_RLS_WORLD.conversations[1].ID,
        );
        assert.ok(elevatedObs?.PromptRunID, 'Elevated co-agent prompt run must persist');
        createdIds.agentRuns.push(elevatedObs.CoAgentRunID);
        createdIds.promptRuns.push(elevatedObs.PromptRunID);
        createdIds.runSteps.push(elevatedObs.CoAgentRunStepID);
        const elevatedRows = await db.query(
            `SELECT ${col(p, 'UserID')} AS "UserID" FROM ${tbl(p, 'AIPromptRun')} WHERE ${col(p, 'ID')} = ${sqlLit(elevatedObs.PromptRunID)}`
        );
        assert.ok(UUIDsEqual(elevatedRows[0].UserID, uiOperator2.ID), 'Post-fix elevated AIPromptRun must attribute explicit userID');
        recordAssertion('elevated-context-preserves-explicit-userid-attribution');

        // 3d. Adversarial RLS boundaries on the real provider:
        //     cross-user refused, unlinked standalone run refused, and roleless anonymous visitor denied
        //     (the anonVisitor call deliberately triggers `RealtimeClientSessionService.createCoAgentRun save failed: Permission denied on MJ: AI Agent Runs`).
        const crossUserAccum = await svc.AccumulatePromptRunUsage(obs.PromptRunID, 500, 100, crossTenantUser, provider);
        assert.equal(crossUserAccum, false, 'Cross-user AccumulatePromptRunUsage must be refused under sensitive RLS');

        const standaloneAccum = await svc.AccumulatePromptRunUsage(sp.ID, 500, 100, uiOperator, provider);
        assert.equal(standaloneAccum, false, 'Unlinked standalone AIPromptRun must stay hidden/unwritable to UI user');

        const anonObs = await svc.CreateCoAgentObservabilityRun(
            coAgent,
            resolvedPromptId,
            resolvedModelId,
            resolvedVendorId,
            anonVisitor.ID,
            COAGENT_PROMPT_RUN_RLS_WORLD.agentSessions[0].ID,
            anonVisitor,
            provider,
        );
        assert.equal(anonObs, null, 'Roleless anonymous visitor must be denied AI run creation');
        recordAssertion('adversarial-rls-isolation-boundaries-enforced');

        // 3e. Confirm Metadata wrapper unwrapping works end-to-end on the real provider
        const prevMetaProvider = Metadata.Provider;
        Metadata.Provider = provider;
        try {
            const wrappedObs = await svc.CreateCoAgentObservabilityRun(
                coAgent,
                resolvedPromptId,
                resolvedModelId,
                resolvedVendorId,
                uiOperator.ID,
                COAGENT_PROMPT_RUN_RLS_WORLD.agentSessions[0].ID,
                uiOperator,
                new Metadata(),
            );
            assert.ok(wrappedObs?.PromptRunID, 'Metadata wrapper must unwrap to underlying provider');
            createdIds.agentRuns.push(wrappedObs.CoAgentRunID);
            createdIds.promptRuns.push(wrappedObs.PromptRunID);
            createdIds.runSteps.push(wrappedObs.CoAgentRunStepID);
        } finally {
            Metadata.Provider = prevMetaProvider;
        }
        recordAssertion('metadata-wrapper-unwrapping-verified');

        return {
            check: 'coagent-prompt-run-rls',
            platform: p,
            providerMode: isRealProviderMode ? 'real-mj-data-provider' : 'in-memory-unit-override',
            ...(harness ? { roleVerification: harness.roleVerification } : {}),
            passed: true,
            seedRecordCount: countSeededCoAgentRlsWorldRecords(),
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        WellKnownUserSource.Instance.GetSystemUser = prevGetSystemUser;
        WellKnownUserSource.Instance.IsSystemUser = prevIsSystemUser;
        AgentRunWatchdog.Instance.Track = prevTrack;
        AgentRunWatchdog.Instance.Untrack = prevUntrack;
        await cleanup();
        await db.close();
    }
}
