import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    REALTIME_GREETING_CLOSE_WORLD,
    countSeededRealtimeGreetingCloseWorldRecords,
} from '../world/realtime-greeting-and-room-close-world.mjs';
import { runRealtimeGreetingAndRoomCloseCheck } from './realtime-greeting-and-room-close.check.mjs';

function createInMemoryWorldDb(platform) {
    const companies = new Map();
    const roles = new Map();
    const users = new Map();
    const userRoles = [];
    const entityPermissions = [];
    const userSettings = new Map();
    const bridgeProviders = new Map();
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
                if (sqlText.includes('AIBridgeProvider')) bridgeProviders.clear();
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
                    { ID: 'ent-ai-bridge-providers', Name: 'MJ: AI Bridge Providers' },
                    { ID: 'ent-ai-agent-session-bridges', Name: 'MJ: AI Agent Session Bridges' },
                ];
            }

            if (sqlText.startsWith('INSERT INTO')) {
                const valuesMatch = sqlText.match(/VALUES \((.*)\)$/s);
                const vals = valuesMatch ? parseTupleValues(valuesMatch[1]) : [];
                if (sqlText.includes('AIBridgeProvider')) {
                    bridgeProviders.set(String(vals[0]), {
                        ID: vals[0],
                        Name: vals[1],
                        Description: vals[2],
                        BridgeType: vals[3],
                        DriverClass: vals[4],
                        Status: vals[5],
                        SupportedFeatures: vals[6],
                        Configuration: vals[7],
                    });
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
                    users.set(String(vals[0]), { ID: vals[0], Name: vals[1], FirstName: vals[2], LastName: vals[3], Email: vals[4] });
                } else if (sqlText.includes('Role')) {
                    roles.set(String(vals[0]), { ID: vals[0], Name: vals[1], Description: vals[2] });
                } else if (sqlText.includes('Company')) {
                    companies.set(String(vals[0]), { ID: vals[0], Name: vals[1], Description: vals[2], Website: vals[3] });
                }
                return [];
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('EntityPermission')) {
                return entityPermissions;
            }
            if (sqlText.startsWith('SELECT') && sqlText.includes('AIBridgeProvider')) {
                return Array.from(bridgeProviders.values()).filter((bp) => bp.Status === 'Active');
            }
            if (sqlText.startsWith('SELECT') && sqlText.includes('UserSetting')) {
                return Array.from(userSettings.values());
            }
            return [];
        },
        async close() {
            closed = true;
        },
    };
}

describe('Realtime Greeting Suppression & LiveKit Room-Close World Integration Check', () => {
    it('seeds >= 20 multi-entity records across Companies, Roles, EntityPermissions, Users, UserSettings, and AIBridgeProviders', () => {
        assert.ok(countSeededRealtimeGreetingCloseWorldRecords() >= 20);
        assert.equal(REALTIME_GREETING_CLOSE_WORLD.bridgeProviders.length, 3);
    });

    it('executes full functional and adversarial checks for SQL Server dialect', async () => {
        const db = createInMemoryWorldDb('sqlserver');
        const result = await runRealtimeGreetingAndRoomCloseCheck(db);
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 6);
        assert.equal(db.isClosed, true);
    });

    it('executes full functional and adversarial checks for PostgreSQL dialect', async () => {
        const db = createInMemoryWorldDb('postgresql');
        const result = await runRealtimeGreetingAndRoomCloseCheck(db);
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 6);
        assert.equal(db.isClosed, true);
    });
});
