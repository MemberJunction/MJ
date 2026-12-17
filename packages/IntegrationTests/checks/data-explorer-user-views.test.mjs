import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DATA_EXPLORER_WORLD, countSeededDataExplorerWorldRecords } from '../world/data-explorer-user-views-world.mjs';
import { runDataExplorerUserViewsCheck } from './data-explorer-user-views.check.mjs';

function createInMemoryWorldDb(platform) {
    const companies = new Map();
    const roles = new Map();
    const users = new Map();
    const userRoles = [];
    const entityPermissions = [];
    const userSettings = new Map();
    const userViewCategories = new Map();
    const resourcePermissions = new Map();
    const userViews = new Map();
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
                if (sqlText.includes('ResourcePermission')) resourcePermissions.clear();
                else if (sqlText.includes('UserViewCategory')) userViewCategories.clear();
                else if (sqlText.includes('UserView')) userViews.clear();
                else if (sqlText.includes('UserSetting')) userSettings.clear();
                else if (sqlText.includes('EntityPermission')) entityPermissions.length = 0;
                else if (sqlText.includes('UserRole')) userRoles.length = 0;
                else if (sqlText.includes('User')) users.clear();
                else if (sqlText.includes('Role')) roles.clear();
                else if (sqlText.includes('Company')) companies.clear();
                return [];
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('ResourceType') && !sqlText.includes('ResourcePermission')) {
                return [{ ID: 'rt-user-views', Name: 'User Views' }];
            }

            if ((sqlText.includes('FROM') && sqlText.includes('Entity"')) || sqlText.includes('FROM [__mj].[Entity]')) {
                return [
                    { ID: 'ent-companies', Name: 'MJ: Companies', AllowUpdateAPI: true },
                    { ID: 'ent-user-views', Name: 'MJ: User Views', AllowUpdateAPI: true },
                    { ID: 'ent-user-settings', Name: 'MJ: User Settings', AllowUpdateAPI: true },
                    { ID: 'ent-view-types', Name: 'MJ: View Types', AllowUpdateAPI: true },
                ];
            }

            if (sqlText.includes('ViewType')) {
                return [
                    { ID: 'vt-grid', Name: 'Grid', DisplayName: 'Grid', DriverClass: 'GridViewType', IsActive: true },
                    { ID: 'vt-cards', Name: 'Cards', DisplayName: 'Cards', DriverClass: 'CardsViewType', IsActive: true },
                    { ID: 'vt-timeline', Name: 'Timeline', DisplayName: 'Timeline', DriverClass: 'TimelineViewType', IsActive: true },
                ];
            }

            if (sqlText.startsWith('INSERT INTO')) {
                const valuesMatch = sqlText.match(/VALUES \((.*)\)$/s);
                const vals = valuesMatch ? parseTupleValues(valuesMatch[1]) : [];
                if (sqlText.includes('EntityPermission')) {
                    entityPermissions.push({ EntityID: vals[0], RoleID: vals[1], CanRead: Boolean(vals[2]), CanCreate: Boolean(vals[3]), CanUpdate: Boolean(vals[4]), CanDelete: Boolean(vals[5]) });
                } else if (sqlText.includes('ResourcePermission')) {
                    resourcePermissions.set(String(vals[0]), { ID: vals[0], ResourceTypeID: vals[1], ResourceRecordID: vals[2], Type: vals[3], RoleID: vals[4], UserID: vals[5], PermissionLevel: vals[6], Status: vals[7] });
                } else if (sqlText.includes('UserViewCategory')) {
                    userViewCategories.set(String(vals[0]), { ID: vals[0], Name: vals[1], Description: vals[2], EntityID: vals[3], UserID: vals[4] });
                } else if (sqlText.includes('UserView')) {
                    userViews.set(String(vals[0]), { ID: vals[0], UserID: vals[1], EntityID: vals[2], CategoryID: vals[3], Name: vals[4], Description: vals[5], IsShared: Boolean(vals[6]), IsDefault: Boolean(vals[7]), GridState: vals[8], FilterState: vals[9] });
                } else if (sqlText.includes('UserSetting')) {
                    userSettings.set(String(vals[0]), { ID: vals[0], UserID: vals[1], Setting: vals[2], Value: vals[3] });
                } else if (sqlText.includes('UserRole')) {
                    userRoles.push({ UserID: vals[0], RoleID: vals[1] });
                } else if (sqlText.includes('Company')) {
                    companies.set(String(vals[0]), { ID: vals[0], Name: vals[1], Description: vals[2], Website: vals[3] });
                } else if (sqlText.includes('Role')) {
                    roles.set(String(vals[0]), { ID: vals[0], Name: vals[1], Description: vals[2] });
                } else if (sqlText.includes('User')) {
                    users.set(String(vals[0]), { ID: vals[0], Name: vals[1], FirstName: vals[2], LastName: vals[3], Email: vals[4] });
                }
                return [];
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('UserSetting')) {
                return Array.from(userSettings.values());
            }
            if (sqlText.startsWith('SELECT') && sqlText.includes('UserViewCategory')) {
                return Array.from(userViewCategories.values());
            }
            if (sqlText.startsWith('SELECT') && sqlText.includes('ResourcePermission')) {
                return Array.from(resourcePermissions.values());
            }
            if (sqlText.startsWith('SELECT') && sqlText.includes('EntityPermission')) {
                return entityPermissions;
            }
            if (sqlText.startsWith('SELECT') && sqlText.includes('UserView')) {
                const analystId = DATA_EXPLORER_WORLD.users[1].ID.toLowerCase();
                return Array.from(userViews.values()).filter(
                    (v) => String(v.UserID).toLowerCase() === analystId || Boolean(v.IsShared)
                );
            }
            if (sqlText.startsWith('UPDATE')) {
                for (const id of DATA_EXPLORER_WORLD.companies.slice(3).map((c) => c.ID)) {
                    const rec = companies.get(id);
                    if (rec) {
                        rec.Description = 'Bulk updated via DX integration check';
                    }
                }
                return [];
            }
            if (sqlText.startsWith('SELECT') && sqlText.includes('Company')) {
                return DATA_EXPLORER_WORLD.companies.slice(3).map((c) => companies.get(c.ID));
            }
            return [];
        },
        async close() {
            closed = true;
        },
    };
}

describe('Data Explorer & User Views World Integration Check', () => {
    it('seeds >= 20 multi-entity records across Companies, Roles, EntityPermissions, Users, UserSettings, and UserViews', () => {
        assert.ok(countSeededDataExplorerWorldRecords() >= 20);
    });

    it('executes full functional and adversarial checks for SQL Server dialect', async () => {
        const db = createInMemoryWorldDb('sqlserver');
        const result = await runDataExplorerUserViewsCheck(db);
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 13);
        assert.equal(db.isClosed, true);
    });

    it('executes full functional and adversarial checks for PostgreSQL dialect', async () => {
        const db = createInMemoryWorldDb('postgresql');
        const result = await runDataExplorerUserViewsCheck(db);
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 13);
        assert.equal(db.isClosed, true);
    });
});
