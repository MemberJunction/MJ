import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    ROOM_HANDOFF_CONTEXT_WORLD,
    countSeededRoomHandoffContextWorldRecords,
} from '../world/room-handoff-context-world.mjs';
import { runRoomHandoffContextCheck } from './room-handoff-context.check.mjs';

function createInMemoryWorldDb(platform) {
    const companies = new Map();
    const roles = new Map();
    const users = new Map();
    const userRoles = [];
    const entityPermissions = [];
    const userSettings = new Map();
    const interactions = new Map();
    const conversations = new Map();
    const interactionOffers = new Map();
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
                if (sqlText.includes('InteractionOffer')) interactionOffers.clear();
                else if (sqlText.includes('Interaction')) interactions.clear();
                else if (sqlText.includes('Conversation')) conversations.clear();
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
                    { ID: 'ent-interactions', Name: 'MJ: Interactions' },
                    { ID: 'ent-interaction-offers', Name: 'MJ: Interaction Offers' },
                    { ID: 'ent-conversations', Name: 'MJ: Conversations' },
                ];
            }

            if (sqlText.startsWith('INSERT INTO')) {
                const valuesMatch = sqlText.match(/VALUES \((.*)\)$/s);
                const vals = valuesMatch ? parseTupleValues(valuesMatch[1]) : [];
                if (sqlText.includes('InteractionOffer')) {
                    interactionOffers.set(String(vals[0]), {
                        ID: vals[0],
                        InteractionID: vals[1],
                        TargetUserID: vals[2],
                        OfferedByAgentID: vals[3],
                        Mode: vals[4],
                        Status: vals[5],
                        RoomName: vals[6],
                        CallerLabel: vals[7],
                        Summary: vals[8],
                        OfferedAt: vals[9],
                        ExpiresAt: vals[10],
                        RespondedAt: null,
                    });
                } else if (sqlText.includes('Interaction')) {
                    interactions.set(String(vals[0]), {
                        ID: vals[0],
                        Channel: vals[1],
                        Direction: vals[2],
                        Status: vals[3],
                        RoomName: vals[4],
                        RemoteAddress: vals[5],
                        ExternalID: vals[6],
                    });
                } else if (sqlText.includes('Conversation')) {
                    conversations.set(String(vals[0]), { ID: vals[0], Name: vals[1], UserID: vals[2] });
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

            if (sqlText.startsWith('UPDATE') && sqlText.includes('InteractionOffer')) {
                const statusMatch = sqlText.match(/Status(?:"|\]) = '([^']+)'/);
                const idMatch = sqlText.match(/WHERE (?:"ID"|\[ID\]) = '([^']+)'/);
                const row = idMatch ? interactionOffers.get(idMatch[1]) : undefined;
                if (row && statusMatch) {
                    row.Status = statusMatch[1];
                    row.RespondedAt = new Date().toISOString();
                }
                return [];
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('EntityPermission')) {
                return entityPermissions;
            }
            if (sqlText.startsWith('SELECT') && sqlText.includes('InteractionOffer')) {
                const idMatch = sqlText.match(/WHERE (?:"ID"|\[ID\]) = '([^']+)'/);
                if (idMatch) {
                    const row = interactionOffers.get(idMatch[1]);
                    return row ? [row] : [];
                }
                const targetMatch = sqlText.match(/WHERE (?:"TargetUserID"|\[TargetUserID\]) = '([^']+)'/);
                if (targetMatch) {
                    return Array.from(interactionOffers.values()).filter(
                        (r) => String(r.TargetUserID).toLowerCase() === targetMatch[1].toLowerCase()
                    );
                }
                return Array.from(interactionOffers.values());
            }
            if (sqlText.startsWith('SELECT') && sqlText.includes('Interaction')) {
                const roomMatch = sqlText.match(/= '([^']+)'/);
                const roomName = roomMatch?.[1];
                return Array.from(interactions.values()).filter(
                    (ix) => (!roomName || ix.RoomName === roomName) && ix.Status === 'Active'
                );
            }
            return [];
        },
        async close() {
            closed = true;
        },
    };
}

describe('Room HandoffContext World Integration Check', () => {
    it('seeds >= 20 multi-entity records across Companies, Roles, EntityPermissions, Users, UserSettings, Interactions, and Conversations', () => {
        assert.ok(countSeededRoomHandoffContextWorldRecords() >= 20);
        assert.equal(ROOM_HANDOFF_CONTEXT_WORLD.interactions.length, 3);
        assert.equal(ROOM_HANDOFF_CONTEXT_WORLD.conversations.length, 2);
    });

    it('executes full functional and adversarial checks for SQL Server dialect', async () => {
        const db = createInMemoryWorldDb('sqlserver');
        const result = await runRoomHandoffContextCheck(db);
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 7);
        assert.equal(db.isClosed, true);
    });

    it('executes full functional and adversarial checks for PostgreSQL dialect', async () => {
        const db = createInMemoryWorldDb('postgresql');
        const result = await runRoomHandoffContextCheck(db);
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 7);
        assert.equal(db.isClosed, true);
    });
});
