import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BRAND_CORE_WORLD, countSeededBrandCoreWorldRecords } from '../world/brand-core-world.mjs';
import { buildWorldEntityInfos, runBrandCoreSlice1Check } from './brand-core-slice1.check.mjs';
import { UserInfo } from '../../MJCore/dist/index.js';

function createBrandCoreWorldProvider() {
    const entities = buildWorldEntityInfos();
    const tables = {
        'MJ: Brands': BRAND_CORE_WORLD.brands.map((r) => ({ ...r })),
        'MJ: Brand Kits': BRAND_CORE_WORLD.brandKits.map((r) => ({ ...r })),
        'MJ: Brand Kit Assets': BRAND_CORE_WORLD.brandKitAssets.map((r) => ({ ...r })),
        'MJ: Brand Kit Versions': BRAND_CORE_WORLD.brandKitVersions.map((r) => ({ ...r })),
        'MJ: Themes': BRAND_CORE_WORLD.themes.map((r) => ({ ...r })),
        'MJ: Communication Senders': BRAND_CORE_WORLD.senders.map((r) => ({ ...r })),
        'MJ: Communication Sender Types': [],
        'MJ: Graph Types': BRAND_CORE_WORLD.graphTypes.map((r) => ({ ...r })),
        'MJ: Graphs': BRAND_CORE_WORLD.graphs.map((r) => ({ ...r })),
        'MJ: Graph Permissions': BRAND_CORE_WORLD.graphPermissions.map((r) => ({ ...r })),
        'MJ: Communication Base Message Types': [],
        'MJ: Communication Providers': [],
        'MJ: Communication Provider Message Types': [],
        'MJ: Entity Communication Message Types': [],
        'MJ: Entity Communication Fields': [],
        'MJ: Communication Principals': [],
        'MJ: Jurisdictions': [],
        'MJ: Jurisdiction Members': [],
        'MJ: Communication Compliance Regimes': [],
        'MJ: Communication Compliance Rule Types': [],
        'MJ: Communication Compliance Regime Rules': [],
        'MJ: Communication Compliance Regime Jurisdictions': [],
        'MJ: Communication Suppression Policies': [],
    };

    const makeEntityProxy = (entityName, row, isNew) => {
        const state = { ...row };
        const entity = {
            TransactionGroup: null,
            LatestResult: { CompleteMessage: '' },
            NewRecord() {
                state.ID = randomUUID();
            },
            async Load(id) {
                const rows = tables[entityName] ?? [];
                const found = rows.find((r) => String(r.ID).toLowerCase() === String(id).toLowerCase());
                if (!found) return false;
                Object.assign(state, found);
                return true;
            },
            async Save() {
                if (entity.TransactionGroup) {
                    entity.TransactionGroup._ops.push(async () => {
                        const prevTg = entity.TransactionGroup;
                        entity.TransactionGroup = null;
                        await entity.Save();
                        entity.TransactionGroup = prevTg;
                    });
                    return true;
                }
                const rows = tables[entityName] ?? [];
                if (!state.ID) state.ID = randomUUID();
                const idx = rows.findIndex((r) => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                if (idx >= 0) {
                    rows[idx] = { ...state };
                } else {
                    rows.push({ ...state });
                }
                return true;
            },
            async Delete() {
                const rows = tables[entityName] ?? [];
                const idx = rows.findIndex((r) => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                if (idx >= 0) rows.splice(idx, 1);
                return true;
            },
        };

        return new Proxy(entity, {
            get(target, prop) {
                if (prop in target) return target[prop];
                if (typeof prop === 'string' && prop.endsWith('Object')) {
                    const baseProp = prop.slice(0, -6);
                    const raw = state[baseProp];
                    return typeof raw === 'string' ? JSON.parse(raw) : raw ?? null;
                }
                return state[prop];
            },
            set(target, prop, value) {
                if (prop in target) {
                    target[prop] = value;
                    return true;
                }
                state[prop] = value;
                return true;
            },
        });
    };

    const provider = {
        Entities: entities,
        ProviderType: 'Database',
        InstanceConnectionString: 'brand-core-slice1-memory',
        CurrentUser: new UserInfo(null, {
            ID: BRAND_CORE_WORLD.users[0].ID,
            Name: BRAND_CORE_WORLD.users[0].Name,
            Email: BRAND_CORE_WORLD.users[0].Email,
            Type: 'User',
            IsActive: true,
        }),
        Authorizations: [],
        AuthorizationRoles: [],
        Applications: [],
        Roles: [],
        RowLevelSecurityFilters: [],
        AuditLogTypes: [],
        Queries: [],
        QueryFields: [],
        QueryCategories: [],
        QueryPermissions: [],
        QueryEntities: [],
        QueryParameters: [],
        QueryDependencies: [],
        SQLDialects: [],
        QuerySQLs: [],
        Libraries: [],
        EntityByName(name) {
            const lower = name?.trim().toLowerCase();
            return entities.find((e) => e.Name.toLowerCase() === lower);
        },
        EntityByID(id) {
            return entities.find((e) => String(e.ID).toLowerCase() === String(id).toLowerCase());
        },
        async GetEntityObject(entityName) {
            return makeEntityProxy(entityName, {}, true);
        },
        async CreateTransactionGroup() {
            const tg = {
                _ops: [],
                AddVariable() {},
                async Submit() {
                    for (const op of tg._ops) {
                        await op();
                    }
                    return true;
                },
            };
            return tg;
        },
        async RunView(params) {
            const entityName = params.EntityName;
            let rows = [...(tables[entityName] ?? [])];
            const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
            const trimmedFilter = filter.trim();
            const pkMatch = /(?:^|[\s(])\[?ID\]?\s*=\s*'([^']+)'/i.exec(trimmedFilter);
            if (pkMatch) {
                rows = rows.filter((r) => String(r.ID).toLowerCase() === pkMatch[1].toLowerCase());
            }
            const bkMatch = /(?:^|[\s(])\[?BrandKitID\]?\s*=\s*'([^']+)'/i.exec(filter);
            if (bkMatch) {
                rows = rows.filter((r) => String(r.BrandKitID).toLowerCase() === bkMatch[1].toLowerCase());
            }
            if (/Status\s*=\s*'Active'/i.test(filter)) {
                rows = rows.filter((r) => r.Status === 'Active');
            }
            if (/IsDefault\s*=\s*1\b/i.test(filter)) {
                rows = rows.filter((r) => r.IsDefault === true || r.IsDefault === 1);
            }
            const userOrRole = /^\(UserID='([^']+)'\)\s+OR\s+\(RoleID IN \(([^)]*)\)\)$/i.exec(trimmedFilter);
            if (userOrRole) {
                const uid = userOrRole[1].toLowerCase();
                const roleIds = new Set(Array.from(userOrRole[2].matchAll(/'([^']*)'/g)).map((m) => m[1].toLowerCase()));
                rows = rows.filter(
                    (r) =>
                        (r.UserID != null && String(r.UserID).toLowerCase() === uid) ||
                        (r.RoleID != null && roleIds.has(String(r.RoleID).toLowerCase())),
                );
            } else if (/^UserID='([^']+)'$/i.test(trimmedFilter)) {
                const uid = /^UserID='([^']+)'$/i.exec(trimmedFilter)[1].toLowerCase();
                rows = rows.filter((r) => r.UserID != null && String(r.UserID).toLowerCase() === uid);
            }
            const userAndDeny = /UserID='([^']+)'\s+AND\s+PermissionLevel='None'\s+AND\s+GraphID\s+IN\s*\(([^)]*)\)/i.exec(trimmedFilter);
            if (userAndDeny) {
                const uid = userAndDeny[1].toLowerCase();
                const gids = new Set(Array.from(userAndDeny[2].matchAll(/'([^']*)'/g)).map((m) => m[1].toLowerCase()));
                rows = rows.filter(
                    (r) =>
                        r.UserID != null &&
                        String(r.UserID).toLowerCase() === uid &&
                        r.PermissionLevel === 'None' &&
                        gids.has(String(r.GraphID).toLowerCase()),
                );
            }
            if (params.ResultType === 'entity_object') {
                rows = rows.map((r) => makeEntityProxy(entityName, r, false));
            }
            return { Success: true, Results: rows, TotalRowCount: rows.length };
        },
        async RunViews(paramsList, contextUser) {
            return Promise.all(paramsList.map((p) => provider.RunView(p, contextUser)));
        },
        async RunQuery(params) {
            return {
                Success: true,
                QueryID: '',
                QueryName: params?.QueryName ?? '',
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: '',
            };
        },
    };

    return provider;
}

describe('Brand Core Slice 1 Cross-Stack Integration', () => {
    it('verifies multi-brand publish/versioning, Theme sync, Sender inheritance, and Canon brand scoping end-to-end', async () => {
        assert.ok(countSeededBrandCoreWorldRecords() >= 20);
        const provider = createBrandCoreWorldProvider();
        const report = await runBrandCoreSlice1Check(provider);
        assert.equal(report.passed, true);
        assert.equal(report.assertionsPassed, 7);
    });
});
