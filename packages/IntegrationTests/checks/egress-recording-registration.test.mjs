import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    EGRESS_RECORDING_REGISTRATION_WORLD,
    countSeededEgressRecordingWorldRecords,
} from '../world/egress-recording-registration-world.mjs';
import { runEgressRecordingRegistrationCheck } from './egress-recording-registration.check.mjs';

function createInMemoryWorldDb(platform) {
    const companies = new Map();
    const roles = new Map();
    const users = new Map();
    const userRoles = [];
    const entityPermissions = [];
    const userSettings = new Map();
    const storageProviders = new Map();
    const interactions = new Map();
    const conversations = new Map();
    const files = new Map();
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
                if (sqlText.includes('FileStorageProvider')) storageProviders.clear();
                else if (sqlText.includes('"File"') || sqlText.includes('[File]')) files.clear();
                else if (sqlText.includes('Conversation')) conversations.clear();
                else if (sqlText.includes('Interaction')) interactions.clear();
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
                    { ID: 'ent-files', Name: 'MJ: Files' },
                    { ID: 'ent-conversations', Name: 'MJ: Conversations' },
                    { ID: 'ent-storage-providers', Name: 'MJ: File Storage Providers' },
                ];
            }

            if (sqlText.startsWith('INSERT INTO')) {
                const valuesMatch = sqlText.match(/VALUES \((.*)\)$/s);
                const vals = valuesMatch ? parseTupleValues(valuesMatch[1]) : [];
                if (sqlText.includes('FileStorageProvider')) {
                    storageProviders.set(String(vals[0]), {
                        ID: vals[0],
                        Name: vals[1],
                        Description: vals[2],
                        ServerDriverKey: vals[3],
                        ClientDriverKey: vals[4],
                        Priority: vals[5],
                        IsActive: Boolean(vals[6]),
                        SupportsSearch: Boolean(vals[7]),
                        RequiresOAuth: Boolean(vals[8]),
                    });
                } else if (sqlText.includes('"File"') || sqlText.includes('[File]')) {
                    files.set(String(vals[0]), {
                        ID: vals[0],
                        Name: vals[1],
                        ProviderID: vals[2],
                        ContentType: vals[3],
                        ProviderKey: vals[4],
                        Status: vals[5],
                    });
                } else if (sqlText.includes('Conversation')) {
                    const isSixCol = vals.length === 6;
                    conversations.set(String(vals[0]), {
                        ID: vals[0],
                        UserID: vals[1],
                        Name: isSixCol ? vals[1] : vals[2],
                        TypeID: isSixCol ? vals[3] : vals[3],
                        ExternalID: isSixCol ? vals[4] : vals[4],
                        ApplicationScope: isSixCol ? vals[5] : vals[5],
                        RecordingFileID: isSixCol ? null : vals[6],
                        EgressID: isSixCol ? null : vals[7],
                    });
                } else if (sqlText.includes('Interaction')) {
                    interactions.set(String(vals[0]), { ID: vals[0], RoomName: vals[4], Status: vals[3] });
                } else if (sqlText.includes('UserSetting')) {
                    userSettings.set(String(vals[0]), { ID: vals[0], UserID: vals[1], Setting: vals[2], Value: vals[3] });
                } else if (sqlText.includes('EntityPermission')) {
                    entityPermissions.push({
                        EntityID: vals[0],
                        RoleID: vals[1],
                        CanRead: Boolean(vals[2]),
                        CanCreate: Boolean(vals[3]),
                        CanUpdate: Boolean(vals[4]),
                        CanDelete: Boolean(vals[5]),
                    });
                } else if (sqlText.includes('UserRole')) {
                    userRoles.push({ UserID: vals[0], RoleID: vals[1] });
                } else if (sqlText.includes('User')) {
                    users.set(String(vals[0]), { ID: vals[0], Name: vals[1] });
                } else if (sqlText.includes('Role')) {
                    roles.set(String(vals[0]), { ID: vals[0], Name: vals[1] });
                } else if (sqlText.includes('Company')) {
                    companies.set(String(vals[0]), { ID: vals[0], Name: vals[1] });
                }
                return [];
            }

            if (sqlText.startsWith('UPDATE') && sqlText.includes('Conversation')) {
                const idMatch = sqlText.match(/WHERE (?:"ID"|\[ID\]) = '([^']+)'/);
                if (idMatch) {
                    const conv = conversations.get(idMatch[1]);
                    const recMatch = sqlText.match(/(?:"RecordingFileID"|\[RecordingFileID\]) = '([^']+)'/);
                    const egMatch = sqlText.match(/(?:"EgressID"|\[EgressID\]) = '([^']+)'/);
                    if (conv && recMatch) conv.RecordingFileID = recMatch[1];
                    if (conv && egMatch) conv.EgressID = egMatch[1];
                }
                return [];
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('EntityPermission')) {
                return entityPermissions;
            }
            if (sqlText.startsWith('SELECT') && (sqlText.includes('"File"') || sqlText.includes('[File]'))) {
                return Array.from(files.values());
            }
            if (sqlText.startsWith('SELECT') && sqlText.includes('Conversation')) {
                const idMatch = sqlText.match(/WHERE (?:"ID"|\[ID\]) = '([^']+)'/);
                if (idMatch) {
                    const row = conversations.get(idMatch[1]);
                    return row ? [row] : [];
                }
                const extMatch = sqlText.match(/WHERE (?:"ExternalID"|\[ExternalID\]) = '([^']+)'/);
                if (extMatch) {
                    return Array.from(conversations.values()).filter((c) => c.ExternalID === extMatch[1]);
                }
                const egMatch = sqlText.match(/WHERE (?:"EgressID"|\[EgressID\]) = '([^']+)'/);
                if (egMatch) {
                    return Array.from(conversations.values()).filter((c) => c.EgressID === egMatch[1]);
                }
                return Array.from(conversations.values());
            }
            return [];
        },
        async close() {
            closed = true;
        },
    };
}

describe('Egress Audio/Track & Canonical Registration World Integration Check', () => {
    it('seeds >= 20 multi-entity records across Companies, Roles, EntityPermissions, Users, UserSettings, StorageProviders, Interactions, and Conversations', () => {
        assert.ok(countSeededEgressRecordingWorldRecords() >= 20);
        assert.equal(EGRESS_RECORDING_REGISTRATION_WORLD.storageProviders.length, 2);
        assert.equal(EGRESS_RECORDING_REGISTRATION_WORLD.conversations.length, 2);
    });

    it('executes full cross-stack and adversarial checks for SQL Server dialect', async () => {
        const db = createInMemoryWorldDb('sqlserver');
        const result = await runEgressRecordingRegistrationCheck(db);
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 6);
        assert.equal(db.isClosed, true);
    });

    it('executes full cross-stack and adversarial checks for PostgreSQL dialect', async () => {
        const db = createInMemoryWorldDb('postgresql');
        const result = await runEgressRecordingRegistrationCheck(db);
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 6);
        assert.equal(db.isClosed, true);
    });
});
