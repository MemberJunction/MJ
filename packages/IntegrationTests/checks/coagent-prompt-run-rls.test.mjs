import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { COAGENT_PROMPT_RUN_RLS_WORLD, countSeededCoAgentRlsWorldRecords } from '../world/coagent-prompt-run-rls-world.mjs';
import { runCoAgentPromptRunRlsCheck } from './coagent-prompt-run-rls.check.mjs';

function createInMemoryCoAgentWorldDb(platform) {
    const companies = new Map();
    const roles = new Map();
    const entityPermissions = [];
    const users = new Map();
    const userRoles = [];
    const conversations = new Map();
    const agentSessions = new Map();
    const agentRuns = new Map();
    const promptRuns = new Map();
    const runSteps = new Map();
    let closed = false;

    const parseTupleValues = (valuesSql) => {
        const out = [];
        let current = '';
        let inString = false;
        for (let i = 0; i < valuesSql.length; i++) {
            const ch = valuesSql[i];
            if (ch === "'") {
                if (inString && valuesSql[i + 1] === "'") {
                    current += "'";
                    i++;
                } else if (inString) {
                    out.push(current);
                    current = '';
                    inString = false;
                } else {
                    current = '';
                    inString = true;
                }
                continue;
            }
            if (!inString) {
                if (ch === ',') {
                    const trimmed = current.trim();
                    if (trimmed.length > 0) {
                        if (trimmed === 'NULL') out.push(null);
                        else if (trimmed === 'TRUE' || trimmed === '1') out.push(true);
                        else if (trimmed === 'FALSE' || trimmed === '0') out.push(false);
                        else out.push(Number.isNaN(Number(trimmed)) ? trimmed : Number(trimmed));
                        current = '';
                    }
                } else {
                    current += ch;
                }
            } else {
                current += ch;
            }
        }
        const tail = current.trim();
        if (tail.length > 0) {
            if (tail === 'NULL') out.push(null);
            else if (tail === 'TRUE' || tail === '1') out.push(true);
            else if (tail === 'FALSE' || tail === '0') out.push(false);
            else out.push(Number.isNaN(Number(tail)) ? tail : Number(tail));
        }
        return out;
    };

    const extractWhereId = (sqlText) => {
        const m = sqlText.match(/WHERE\s+(?:[a-z]+\.)?(?:\[ID\]|"ID")\s*=\s*'([^']+)'/i);
        return m ? m[1] : null;
    };

    return {
        platform,
        get isClosed() {
            return closed;
        },
        async query(sqlText) {
            const hasTable = (name) => sqlText.includes(`"${name}"`) || sqlText.includes(`[${name}]`);
            if (sqlText.startsWith('DELETE FROM')) {
                if (hasTable('AIAgentRunStep')) runSteps.clear();
                else if (hasTable('AIPromptRun')) promptRuns.clear();
                else if (hasTable('AIAgentRun')) agentRuns.clear();
                else if (hasTable('AIAgentSession')) agentSessions.clear();
                else if (hasTable('Conversation')) conversations.clear();
                else if (hasTable('EntityPermission')) entityPermissions.length = 0;
                else if (hasTable('UserRole')) userRoles.length = 0;
                else if (hasTable('User')) users.clear();
                else if (hasTable('Role')) roles.clear();
                else if (hasTable('Company')) companies.clear();
                return [];
            }

            if (sqlText.includes('FROM') && hasTable('Entity')) {
                return [
                    { ID: 'ent-prompt-runs', Name: 'MJ: AI Prompt Runs' },
                    { ID: 'ent-agent-runs', Name: 'MJ: AI Agent Runs' },
                    { ID: 'ent-run-steps', Name: 'MJ: AI Agent Run Steps' },
                ];
            }

            if (hasTable('RowLevelSecurityFilter')) {
                return [
                    { Name: 'UI: Own AI Prompt Runs' },
                    { Name: 'UI: Own AI Prompt Runs (Create)' },
                    { Name: 'UI: Own AI Agent Runs' },
                    { Name: 'UI: Own AI Agent Run Steps' },
                ];
            }

            if (sqlText.startsWith('INSERT INTO')) {
                const valuesMatch = sqlText.match(/VALUES\s*\((.*)\)$/s);
                const vals = valuesMatch ? parseTupleValues(valuesMatch[1]) : [];
                if (hasTable('Company')) {
                    companies.set(String(vals[0]), { ID: vals[0], Name: vals[1] });
                } else if (hasTable('EntityPermission')) {
                    entityPermissions.push({ EntityID: vals[0], RoleID: vals[1], CanRead: Boolean(vals[2]) });
                } else if (hasTable('Role')) {
                    roles.set(String(vals[0]), { ID: vals[0], Name: vals[1] });
                } else if (hasTable('UserRole')) {
                    userRoles.push({ UserID: vals[0], RoleID: vals[1] });
                } else if (hasTable('User')) {
                    users.set(String(vals[0]), { ID: vals[0], Name: vals[1], Email: vals[4] });
                } else if (hasTable('Conversation')) {
                    conversations.set(String(vals[0]), { ID: vals[0], Name: vals[1], UserID: vals[2] });
                } else if (hasTable('AIAgentSession')) {
                    agentSessions.set(String(vals[0]), { ID: vals[0], ConversationID: vals[1], UserID: vals[2], AgentID: vals[3], Status: vals[4] });
                } else if (hasTable('AIAgentRunStep')) {
                    runSteps.set(String(vals[0]), {
                        ID: vals[0],
                        AgentRunID: vals[1],
                        StepNumber: vals[2],
                        StepType: vals[3],
                        StepName: vals[4],
                        TargetID: vals[5],
                        TargetLogID: vals[6],
                        Status: vals[7],
                        StartedAt: vals[8],
                    });
                } else if (hasTable('AIPromptRun')) {
                    promptRuns.set(String(vals[0]), {
                        ID: vals[0],
                        PromptID: vals[1],
                        ModelID: vals[2],
                        VendorID: vals[3],
                        AgentID: vals[4],
                        UserID: vals[5],
                        RunAt: vals[6],
                        RunType: vals[7],
                        Status: vals[8],
                        TokensPrompt: null,
                        TokensCompletion: null,
                        TokensUsed: null,
                        Cost: null,
                        TotalCost: null,
                        CostCurrency: null,
                        ModelSpecificResponseDetails: null,
                        Messages: null,
                    });
                } else if (hasTable('AIAgentRun')) {
                    agentRuns.set(String(vals[0]), {
                        ID: vals[0],
                        AgentID: vals[1],
                        Status: vals[2],
                        StartedAt: vals[3],
                        AgentSessionID: vals[4],
                        ConversationID: vals[5],
                        UserID: vals[6],
                        TotalPromptTokensUsed: null,
                        TotalCompletionTokensUsed: null,
                        TotalTokensUsed: null,
                        TotalCost: null,
                    });
                }
                return [];
            }

            if (sqlText.startsWith('UPDATE')) {
                const id = extractWhereId(sqlText);
                if (hasTable('AIPromptRun') && id && promptRuns.has(id)) {
                    const row = promptRuns.get(id);
                    const assign = (field, isNum = false) => {
                        const re = new RegExp(`(?:\\[${field}\\]|"${field}")\\s*=\\s*(NULL|'[^']*'|[-0-9.]+|TRUE|FALSE)`, 'i');
                        const m = sqlText.match(re);
                        if (m) {
                            if (m[1] === 'NULL') row[field] = null;
                            else if (m[1].startsWith("'")) row[field] = m[1].slice(1, -1);
                            else if (m[1] === 'TRUE' || m[1] === 'FALSE') row[field] = m[1] === 'TRUE';
                            else row[field] = isNum ? Number(m[1]) : m[1];
                        }
                    };
                    assign('Status');
                    assign('TokensPrompt', true);
                    assign('TokensCompletion', true);
                    assign('TokensUsed', true);
                    assign('Cost', true);
                    assign('TotalCost', true);
                    assign('CostCurrency');
                    assign('ModelSpecificResponseDetails');
                } else if (hasTable('AIAgentRunStep') && id && runSteps.has(id)) {
                    const row = runSteps.get(id);
                    const m = sqlText.match(/(?:\[Status\]|"Status")\s*=\s*'([^']*)'/i);
                    if (m) row.Status = m[1];
                } else if (hasTable('AIAgentRun') && id && agentRuns.has(id)) {
                    const row = agentRuns.get(id);
                    const assign = (field, isNum = false) => {
                        const re = new RegExp(`(?:\\[${field}\\]|"${field}")\\s*=\\s*(NULL|'[^']*'|[-0-9.]+|TRUE|FALSE)`, 'i');
                        const m = sqlText.match(re);
                        if (m) {
                            if (m[1] === 'NULL') row[field] = null;
                            else if (m[1].startsWith("'")) row[field] = m[1].slice(1, -1);
                            else row[field] = isNum ? Number(m[1]) : m[1];
                        }
                    };
                    assign('Status');
                    assign('TotalPromptTokensUsed', true);
                    assign('TotalCompletionTokensUsed', true);
                    assign('TotalTokensUsed', true);
                    assign('TotalCost', true);
                }
                return [];
            }

            // SELECTs
            if (sqlText.includes('INNER JOIN') && hasTable('AIAgentRunStep')) {
                const targetLogMatch = sqlText.match(/TargetLogID(?:\]|")?\s*=\s*'([^']+)'/i);
                const userIdMatch = sqlText.match(/UserID(?:\]|")?\s*=\s*'([^']+)'/i);
                if (targetLogMatch && userIdMatch) {
                    const out = [];
                    for (const step of runSteps.values()) {
                        const run = agentRuns.get(step.AgentRunID);
                        if (
                            step.StepType === 'Prompt' &&
                            step.TargetLogID &&
                            step.TargetLogID.toLowerCase() === targetLogMatch[1].toLowerCase() &&
                            run?.UserID &&
                            run.UserID.toLowerCase() === userIdMatch[1].toLowerCase()
                        ) {
                            out.push({ ID: step.ID });
                        }
                    }
                    return out;
                }
                const stepId = extractWhereId(sqlText);
                if (stepId && runSteps.has(stepId)) {
                    const s = runSteps.get(stepId);
                    const r = agentRuns.get(s.AgentRunID);
                    return [{ ...s, OwnerUserID: r?.UserID ?? null }];
                }
                return [];
            }

            if (hasTable('AIPromptRun')) {
                const id = extractWhereId(sqlText);
                return id && promptRuns.has(id) ? [promptRuns.get(id)] : [];
            }

            if (hasTable('AIAgentRun')) {
                const id = extractWhereId(sqlText);
                if (!id || !agentRuns.has(id)) return [];
                const r = agentRuns.get(id);
                const userIdMatch = sqlText.match(/UserID(?:\]|")?\s*=\s*'([^']+)'/i);
                if (userIdMatch && (!r.UserID || r.UserID.toLowerCase() !== userIdMatch[1].toLowerCase())) {
                    return [];
                }
                return [r];
            }

            return [];
        },
        async close() {
            closed = true;
        },
    };
}

describe('Co-Agent AIPromptRun Sensitive RLS World Integration Check (SQL Server & PostgreSQL)', () => {
    for (const platform of ['sqlserver', 'postgresql']) {
        it(`verifies full co-agent AIPromptRun persistence, usage/cost rollup, and RLS boundaries on ${platform}`, async () => {
            const db = createInMemoryCoAgentWorldDb(platform);
            const result = await runCoAgentPromptRunRlsCheck(db);
            assert.equal(result.passed, true);
            assert.equal(result.platform, platform);
            assert.equal(result.seedRecordCount, countSeededCoAgentRlsWorldRecords());
            assert.ok(result.assertionsPassed >= 6);
            assert.equal(db.isClosed, true);
        });
    }
});
