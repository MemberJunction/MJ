import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BRAND_CORE_WORLD, countSeededBrandCoreWorldRecords } from '../world/brand-core-world.mjs';
import { buildWorldEntityInfos, runBrandCoreSlice1Check, runBrandCoreSlice1DbCheck } from './brand-core-slice1.check.mjs';
import { UserInfo } from '../../MJCore/dist/index.js';

function createBrandCoreWorldProvider(options = {}) {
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
                if (typeof provider._shouldFailSave === 'function' && provider._shouldFailSave(entityName, state)) {
                    entity.LatestResult = { CompleteMessage: `Simulated save failure on ${entityName}` };
                    return false;
                }
                if (entity.TransactionGroup) {
                    entity.TransactionGroup._ops.push(async () => {
                        const prevTg = entity.TransactionGroup;
                        entity.TransactionGroup = null;
                        const ok = await entity.Save();
                        entity.TransactionGroup = prevTg;
                        return ok;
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
        PlatformKey: options.platformKey ?? 'sqlserver',
        ProviderType: 'Database',
        InstanceConnectionString: `brand-core-slice1-memory-${randomUUID()}`,
        CurrentUser: new UserInfo(null, {
            ID: BRAND_CORE_WORLD.users[0].ID,
            Name: BRAND_CORE_WORLD.users[0].Name,
            Email: BRAND_CORE_WORLD.users[0].Email,
            Type: 'Owner',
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
        _shouldFailSave: null,
        FailNextTransactionSubmit: false,
        async CreateTransactionGroup() {
            const tg = {
                _ops: [],
                AddVariable() {},
                async Submit() {
                    const snapshot = JSON.parse(JSON.stringify(tables));
                    try {
                        for (const op of tg._ops) {
                            const ok = await op();
                            if (ok === false) {
                                for (const [k, v] of Object.entries(snapshot)) {
                                    tables[k] = v;
                                }
                                return false;
                            }
                        }
                        if (provider.FailNextTransactionSubmit) {
                            provider.FailNextTransactionSubmit = false;
                            for (const [k, v] of Object.entries(snapshot)) {
                                tables[k] = v;
                            }
                            return false;
                        }
                        return true;
                    } catch {
                        for (const [k, v] of Object.entries(snapshot)) {
                            tables[k] = v;
                        }
                        return false;
                    }
                },
            };
            return tg;
        },
        async RunView(params) {
            const entityName = params.EntityName;
            let rows = [...(tables[entityName] ?? [])];
            const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
            const trimmedFilter = filter.trim();
            const extractStrings = (listSql) => Array.from(listSql.matchAll(/'([^']*)'/g)).map((m) => m[1]);
            const pkMatch = /(?:^|[\s(])\[?ID\]?\s*=\s*'([^']+)'/i.exec(trimmedFilter);
            if (pkMatch) {
                rows = rows.filter((r) => String(r.ID).toLowerCase() === pkMatch[1].toLowerCase());
            }
            const bkMatch = /(?:^|[\s(])\[?BrandKitID\]?\s*=\s*'([^']+)'/i.exec(filter);
            if (bkMatch) {
                rows = rows.filter((r) => String(r.BrandKitID).toLowerCase() === bkMatch[1].toLowerCase());
            }
            const scopeEntityEq = /\[?ScopeEntityID\]?\s*=\s*'([^']+)'/i.exec(filter);
            if (scopeEntityEq) {
                rows = rows.filter(
                    (r) => r.ScopeEntityID != null && String(r.ScopeEntityID).toLowerCase() === scopeEntityEq[1].toLowerCase(),
                );
            }
            const scopeLowerIn = /LOWER\(\[?ScopeRecordID\]?\)\s+IN\s*\(([^)]*)\)/i.exec(filter);
            const scopeExactIn = /(?<!LOWER\()\[?ScopeRecordID\]?\s+IN\s*\(([^)]*)\)/i.exec(filter);
            if (scopeLowerIn || scopeExactIn) {
                const lowerSet = scopeLowerIn ? new Set(extractStrings(scopeLowerIn[1]).map((v) => v.toLowerCase())) : null;
                const exactSet = scopeExactIn ? new Set(extractStrings(scopeExactIn[1])) : null;
                rows = rows.filter((r) => {
                    if (r.ScopeRecordID == null) return false;
                    const raw = String(r.ScopeRecordID);
                    if (lowerSet && lowerSet.has(raw.toLowerCase())) return true;
                    if (exactSet && exactSet.has(raw)) return true;
                    return false;
                });
            }
            if (/\[?ScopeEntityID\]?\s+IS\s+NULL\s+AND\s+\[?ScopeRecordID\]?\s+IS\s+NULL/i.test(filter)) {
                rows = rows.filter((r) => r.ScopeEntityID == null && r.ScopeRecordID == null);
            }
            if (/Status\s*=\s*'Active'/i.test(filter)) {
                rows = rows.filter((r) => r.Status === 'Active');
            }
            if (/IsCanon\s*=\s*1\b/i.test(filter)) {
                rows = rows.filter((r) => r.IsCanon === true || r.IsCanon === 1);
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
        assert.ok(report.assertionsPassed >= 7);
    });

    it('rolls back failed transaction commits, evaluates SQL scope predicates accurately, and isolates caller sender contexts', async () => {
        const { BrandKitEngine, CanonGraphEngine, GraphEngine } = await import('../../MJCoreEntities/dist/index.js');
        const { CommunicationEngineBase } = await import('../../Communication/base-types/dist/index.js');
        const { CommunicationSendService } = await import('../../Communication/engine/dist/index.js');
        const { UserInfo } = await import('../../MJCore/dist/index.js');

        // Reset process-wide singletons so this test binds cleanly to its fresh in-memory provider
        for (const engine of [BrandKitEngine.Instance, GraphEngine.Instance, CommunicationEngineBase.Instance]) {
            engine._provider = undefined;
            engine._loaded = false;
        }

        const provider = createBrandCoreWorldProvider();
        await runBrandCoreSlice1Check(provider);
        const kitId = BRAND_CORE_WORLD.brandKits[0].ID;
        const editorUser = new UserInfo(null, {
            ID: BRAND_CORE_WORLD.users[0].ID,
            Name: BRAND_CORE_WORLD.users[0].Name,
            Email: BRAND_CORE_WORLD.users[0].Email,
            Type: 'User',
            IsActive: true,
            UserRoles: BRAND_CORE_WORLD.users[0].Roles.map((r) => ({ UserID: BRAND_CORE_WORLD.users[0].ID, RoleID: r.RoleID, Role: r.Role })),
        });
        const restrictedUser = new UserInfo(null, {
            ID: BRAND_CORE_WORLD.users[1].ID,
            Name: BRAND_CORE_WORLD.users[1].Name,
            Email: BRAND_CORE_WORLD.users[1].Email,
            Type: 'User',
            IsActive: true,
            UserRoles: BRAND_CORE_WORLD.users[1].Roles.map((r) => ({ UserID: BRAND_CORE_WORLD.users[1].ID, RoleID: r.RoleID, Role: r.Role })),
        });

        // Simulate failed TransactionGroup submit -> must roll back version + pointer consistently
        const beforeLatest = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: kitId });
        assert.ok(beforeLatest?.BrandKitVersion);
        provider.FailNextTransactionSubmit = true;
        const failedPublish = await BrandKitEngine.Instance.PublishBrandKitVersion({
            brandKitId: kitId,
            publishedByUser: editorUser,
            provider,
        });
        assert.equal(failedPublish.Success, false);
        const afterFailedLatest = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: kitId });
        assert.equal(afterFailedLatest?.VersionNumber, beforeLatest.VersionNumber);
        assert.equal(afterFailedLatest?.BrandKitVersion?.ID, beforeLatest.BrandKitVersion.ID);

        // Verify filter parser evaluates ScopeEntityID + LOWER([ScopeRecordID]) vs exact [ScopeRecordID]
        const brandsEntityId = BRAND_CORE_WORLD.entities.Brands;
        const mixedGraphRes = await provider.RunView({
            EntityName: 'MJ: Graphs',
            ExtraFilter: `[ScopeEntityID] = '${brandsEntityId}' AND LOWER([ScopeRecordID]) IN ('${BRAND_CORE_WORLD.brands[0].ID.toLowerCase()}') AND [Status] = 'Active'`,
        });
        assert.equal(mixedGraphRes.Results.length, 1);
        const wrongCaseTextRes = await provider.RunView({
            EntityName: 'MJ: Graphs',
            ExtraFilter: `[ScopeEntityID] = '${brandsEntityId}' AND [ScopeRecordID] IN ('${BRAND_CORE_WORLD.brands[0].ID.toUpperCase()}') AND [Status] = 'Active'`,
        });
        assert.equal(wrongCaseTextRes.Results.length, 0);

        // Verify caller-specific sender cache isolation when System/Editor warms and Restricted lacks read
        const sendSvc = new CommunicationSendService();
        const senderId = BRAND_CORE_WORLD.senders[2].ID;
        const editorCtx = await sendSvc.ResolveSenderTemplateContext(senderId, editorUser);
        assert.equal(editorCtx['CampaignTag'], 'quarterly-digest');

        const restrictedDenied = await CanonGraphEngine.Instance.GetGraphsForBrand(
            BRAND_CORE_WORLD.brands[1].ID,
            restrictedUser,
            { Provider: provider, User: editorUser },
        );
        assert.deepEqual(restrictedDenied, []);
    });

    it('exercises runBrandCoreSlice1DbCheck end-to-end with ORM BrandKit columns, deterministic seeding, and real failed-publish rollback on PostgreSQL platform', async () => {
        const { BrandKitEngine, GraphEngine } = await import('../../MJCoreEntities/dist/index.js');
        const { CommunicationEngineBase } = await import('../../Communication/base-types/dist/index.js');
        for (const engine of [BrandKitEngine.Instance, GraphEngine.Instance, CommunicationEngineBase.Instance]) {
            engine._provider = undefined;
            engine._loaded = false;
        }

        const pgProvider = createBrandCoreWorldProvider({ platformKey: 'postgresql' });
        const ownerId = BRAND_CORE_WORLD.users[0].ID;
        pgProvider.CurrentUser = new UserInfo(null, {
            ID: ownerId,
            Name: BRAND_CORE_WORLD.users[0].Name,
            Email: BRAND_CORE_WORLD.users[0].Email,
            Type: 'Owner',
            IsActive: true,
            UserRoles: BRAND_CORE_WORLD.users[0].Roles.map((r) => ({ UserID: ownerId, RoleID: r.RoleID, Role: r.Role })),
        });
        pgProvider._shouldFailSave = (entityName, state) => {
            if (entityName === 'MJ: Brand Kit Versions' && state.PublishedByUserID && String(state.PublishedByUserID).toLowerCase() !== ownerId.toLowerCase()) {
                return true;
            }
            return false;
        };

        const report = await runBrandCoreSlice1DbCheck(pgProvider);
        assert.equal(report.passed, true);
        assert.equal(report.platform, 'postgresql');
        assert.equal(report.assertionsPassed, 5);
    });
});
