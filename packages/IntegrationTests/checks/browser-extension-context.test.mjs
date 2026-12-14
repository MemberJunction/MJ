import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    BROWSER_EXTENSION_WORLD,
    countSeededBrowserExtensionWorldRecords,
} from '../world/browser-extension-world.mjs';
import { runBrowserExtensionContextCheck } from './browser-extension-context.check.mjs';

function createInMemoryBrowserExtensionWorldDb(platform) {
    const companies = new Map();
    const roles = new Map();
    const users = new Map();
    const userRoles = [];
    const entityPermissions = [];
    const userSettings = new Map();
    const tasks = new Map();
    const conversations = new Map();
    const artifacts = new Map();
    const recordArtifacts = new Map();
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

    return {
        platform,
        get isClosed() {
            return closed;
        },
        async query(sqlText) {
            if (sqlText.startsWith('DELETE FROM')) {
                if (sqlText.includes('RecordArtifact')) recordArtifacts.clear();
                else if (sqlText.includes('Artifact')) artifacts.clear();
                else if (sqlText.includes('Conversation')) conversations.clear();
                else if (sqlText.includes('Task')) tasks.clear();
                else if (sqlText.includes('UserSetting')) userSettings.clear();
                else if (sqlText.includes('EntityPermission')) entityPermissions.length = 0;
                else if (sqlText.includes('UserRole')) userRoles.length = 0;
                else if (sqlText.includes('User')) users.clear();
                else if (sqlText.includes('Role')) roles.clear();
                else if (sqlText.includes('Company')) companies.clear();
                return [];
            }

            if ((sqlText.includes('FROM') && sqlText.includes('Entity"')) || sqlText.includes('FROM [__mj].[Entity]')) {
                return [
                    { ID: 'ent-companies', Name: 'MJ: Companies' },
                    { ID: 'ent-ai-agent-channels', Name: 'MJ: AI Agent Channels' },
                    { ID: 'ent-user-settings', Name: 'MJ: User Settings' },
                    { ID: 'ent-users', Name: 'MJ: Users' },
                    { ID: 'ent-user-roles', Name: 'MJ: User Roles' },
                    { ID: 'ent-tasks', Name: 'MJ: Tasks' },
                    { ID: 'ent-conversations', Name: 'MJ: Conversations' },
                    { ID: 'ent-record-artifacts', Name: 'MJ: Record Artifacts' },
                ];
            }

            if (sqlText.includes('TaskType')) {
                return [{ ID: 'task-type-general' }];
            }

            if (sqlText.includes('ArtifactType')) {
                return [{ ID: 'artifact-type-markdown' }];
            }

            if (sqlText.includes('INSERT INTO') && sqlText.includes('Company')) {
                const vals = parseTupleValues(sqlText.slice(sqlText.indexOf('VALUES (') + 8, -1));
                companies.set(vals[0], { ID: vals[0], Name: vals[1], Description: vals[2], Website: vals[3] });
                return [];
            }

            if (sqlText.includes('INSERT INTO') && (sqlText.includes('"Role"') || sqlText.includes('[Role]'))) {
                const vals = parseTupleValues(sqlText.slice(sqlText.indexOf('VALUES (') + 8, -1));
                roles.set(vals[0], { ID: vals[0], Name: vals[1], Description: vals[2] });
                return [];
            }

            if (sqlText.includes('INSERT INTO') && sqlText.includes('EntityPermission')) {
                const vals = parseTupleValues(sqlText.slice(sqlText.indexOf('VALUES (') + 8, -1));
                entityPermissions.push({
                    EntityID: vals[0],
                    RoleID: vals[1],
                    CanRead: vals[2],
                    CanCreate: vals[3],
                    CanUpdate: vals[4],
                    CanDelete: vals[5],
                });
                return [];
            }

            if (sqlText.includes('INSERT INTO') && (sqlText.includes('"User"') || sqlText.includes('[User]'))) {
                const vals = parseTupleValues(sqlText.slice(sqlText.indexOf('VALUES (') + 8, -1));
                users.set(vals[0], { ID: vals[0], Name: vals[1], FirstName: vals[2], LastName: vals[3], Email: vals[4] });
                return [];
            }

            if (sqlText.includes('INSERT INTO') && sqlText.includes('UserRole')) {
                const vals = parseTupleValues(sqlText.slice(sqlText.indexOf('VALUES (') + 8, -1));
                userRoles.push({ UserID: vals[0], RoleID: vals[1] });
                return [];
            }

            if (sqlText.includes('INSERT INTO') && sqlText.includes('UserSetting')) {
                const vals = parseTupleValues(sqlText.slice(sqlText.indexOf('VALUES (') + 8, -1));
                userSettings.set(vals[0], { ID: vals[0], UserID: vals[1], Setting: vals[2], Value: vals[3] });
                return [];
            }

            if (sqlText.includes('INSERT INTO') && sqlText.includes('Task')) {
                const vals = parseTupleValues(sqlText.slice(sqlText.indexOf('VALUES (') + 8, -1));
                tasks.set(vals[0], {
                    ID: vals[0],
                    Name: vals[1],
                    Description: vals[2],
                    TypeID: vals[3],
                    UserID: vals[4],
                    Status: vals[5],
                    PercentComplete: vals[6],
                });
                return [];
            }

            if (sqlText.includes('INSERT INTO') && sqlText.includes('Conversation')) {
                const vals = parseTupleValues(sqlText.slice(sqlText.indexOf('VALUES (') + 8, -1));
                conversations.set(vals[0], {
                    ID: vals[0],
                    UserID: vals[1],
                    Name: vals[2],
                    Description: vals[3],
                    LinkedEntityID: vals[4],
                    LinkedRecordID: vals[5],
                    Status: 'Available',
                });
                return [];
            }

            if (sqlText.includes('INSERT INTO') && sqlText.includes('RecordArtifact')) {
                const vals = parseTupleValues(sqlText.slice(sqlText.indexOf('VALUES (') + 8, -1));
                recordArtifacts.set(vals[0], {
                    ID: vals[0],
                    EntityID: vals[1],
                    RecordID: vals[2],
                    ArtifactID: vals[3],
                    Sequence: vals[4],
                    ContextDescription: vals[5],
                    LinkedByUserID: vals[6],
                    Role: 'General',
                });
                return [];
            }

            if (sqlText.includes('INSERT INTO') && sqlText.includes('Artifact')) {
                const vals = parseTupleValues(sqlText.slice(sqlText.indexOf('VALUES (') + 8, -1));
                artifacts.set(vals[0], {
                    ID: vals[0],
                    Name: vals[1],
                    Description: vals[2],
                    TypeID: vals[3],
                    UserID: vals[4],
                });
                return [];
            }

            if (sqlText.includes('FROM') && sqlText.includes('EntityPermission')) {
                return entityPermissions.filter((ep) => ep.EntityID === 'ent-companies');
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('Company')) {
                const likeMatch = sqlText.match(/LIKE\s+'%([^%']+)%'/i);
                const idMatch = sqlText.match(/=\s*'([^']+)'/i);
                return [...companies.values()].filter((c) => {
                    if (likeMatch) return String(c.Website ?? '').includes(likeMatch[1]);
                    if (idMatch) return c.ID === idMatch[1];
                    return true;
                });
            }

            if (sqlText.startsWith('UPDATE') && sqlText.includes('Company')) {
                const setMatch = sqlText.match(/=\s*'((?:[^']|'')*)'\s+WHERE/i);
                const idMatch = sqlText.match(/WHERE\s+.*=\s*'([^']+)'/i);
                if (setMatch && idMatch && companies.has(idMatch[1])) {
                    companies.get(idMatch[1]).Description = setMatch[1].replace(/''/g, "'");
                }
                return [];
            }

            if (sqlText.startsWith('SELECT') && (sqlText.includes('"User"') || sqlText.includes('[User]'))) {
                const emailMatch = sqlText.match(/Email.*=\s*'([^']+)'/i);
                return [...users.values()].filter((u) => (!emailMatch ? true : u.Email === emailMatch[1]));
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('UserSetting')) {
                const userIdMatch = sqlText.match(/UserID.*=\s*'([^']+)'/i);
                return [...userSettings.values()].filter((s) => (!userIdMatch ? true : s.UserID === userIdMatch[1]));
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('UserRole')) {
                const userIdMatch = sqlText.match(/UserID.*=\s*'([^']+)'/i);
                return userRoles.filter((ur) => (!userIdMatch ? true : ur.UserID === userIdMatch[1]));
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('Task')) {
                const userIdMatch = sqlText.match(/UserID.*=\s*'([^']+)'/i);
                return [...tasks.values()].filter((t) => (!userIdMatch ? true : t.UserID === userIdMatch[1]));
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('Conversation')) {
                const recIdMatch = sqlText.match(/LinkedRecordID.*=\s*'([^']+)'/i);
                return [...conversations.values()].filter((c) => (!recIdMatch ? true : c.LinkedRecordID === recIdMatch[1]));
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('RecordArtifact')) {
                const recIdMatch = sqlText.match(/RecordID.*=\s*'([^']+)'/i);
                return [...recordArtifacts.values()].filter((ra) => (!recIdMatch ? true : ra.RecordID === recIdMatch[1]));
            }

            return [];
        },
        async close() {
            closed = true;
        },
    };
}

describe('browser-extension-context integration check', () => {
    it('seeds realistic multi-entity world records and verifies cross-stack context braiding & security', async () => {
        assert.ok(countSeededBrowserExtensionWorldRecords() >= 20);
        for (const platform of ['sqlserver', 'postgresql']) {
            const db = createInMemoryBrowserExtensionWorldDb(platform);
            const result = await runBrowserExtensionContextCheck(db);
            assert.equal(result.passed, true);
            assert.equal(result.platform, platform);
            assert.equal(result.mode, 'simulator');
            assert.equal(result.seedRunTag, BROWSER_EXTENSION_WORLD.seedRunTag);
            assert.equal(result.assertionsCount, 8);
            assert.ok(result.assertions.includes('mdm-ladder-supervisor-and-brand-schema-verified'));
        }
    });
});
