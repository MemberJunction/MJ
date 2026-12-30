import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { DATA_EXPLORER_WORLD, countSeededDataExplorerWorldRecords } from '../world/data-explorer-user-views-world.mjs';
import { EntityInfo, EntityUserPermissionInfo, FieldPermissionAccess, UserInfo } from '../../MJCore/dist/index.js';
import { ResolveComponentLanguage, ValidateViewAllowlist, IsViewAllowed } from '../../InteractiveComponents/dist/index.js';
import {
    ComponentCompiler,
    CreateInRealmViewingTransport,
    CreateViewingUtilities,
    StripDeniedFieldsFromUserViewInfo,
    UTILITY_MODULE_MARKER,
} from '../../React/runtime/dist/index.js';
import { ComponentLinter, TypeCheckTsxComponentSpec } from '../../React/linter/dist/index.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

function loadMetadataSpec(specRelPath) {
    const absPath = path.join(REPO_ROOT, specRelPath);
    const raw = JSON.parse(fs.readFileSync(absPath, 'utf8'));
    for (const field of ['code', 'description', 'functionalRequirements', 'technicalDesign']) {
        const val = raw[field];
        if (typeof val === 'string' && val.startsWith('@file:')) {
            const targetPath = path.resolve(path.dirname(absPath), val.slice(6));
            raw[field] = fs.readFileSync(targetPath, 'utf8');
        }
    }
    return raw;
}

function createMinimalReactStub() {
    return {
        createElement: (tag, props, ...children) => ({ tag, props, children }),
        useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => undefined],
        useEffect: () => undefined,
        useCallback: (fn) => fn,
        useMemo: (fn) => fn(),
        useRef: (initial) => ({ current: initial }),
        useContext: () => undefined,
        useReducer: () => [undefined, () => undefined],
        useLayoutEffect: () => undefined,
    };
}

function createWorldSecurityFixture() {
    const companiesEntityId = '99000003-7201-4001-8001-000000000001';
    const companyMeta = new EntityInfo({
        ID: companiesEntityId,
        Name: 'MJ: Companies',
        AllowUpdateAPI: true,
        EnableFieldLevelSecurity: true,
        Fields: [
            { ID: 'f-id', EntityID: companiesEntityId, Sequence: 1, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
            {
                ID: 'f-name',
                EntityID: companiesEntityId,
                Sequence: 2,
                Name: 'Name',
                IsNameField: true,
                Type: 'nvarchar',
                EntityFieldPermissions: [
                    { ID: 'p-name-an', EntityFieldID: 'f-name', RoleID: DATA_EXPLORER_WORLD.roles[1].ID, ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess },
                ],
            },
            {
                ID: 'f-website',
                EntityID: companiesEntityId,
                Sequence: 3,
                Name: 'Website',
                Type: 'nvarchar',
                EntityFieldPermissions: [
                    { ID: 'p-web-an', EntityFieldID: 'f-website', RoleID: DATA_EXPLORER_WORLD.roles[1].ID, ReadAccess: FieldPermissionAccess.Allow, UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess },
                ],
            },
            {
                ID: 'f-desc',
                EntityID: companiesEntityId,
                Sequence: 4,
                Name: 'Description',
                Type: 'nvarchar',
                EntityFieldPermissions: [
                    {
                        ID: 'p-desc-editor',
                        EntityFieldID: 'f-desc',
                        RoleID: DATA_EXPLORER_WORLD.roles[0].ID,
                        ReadAccess: FieldPermissionAccess.Allow,
                        UpdateAccess: FieldPermissionAccess.Allow,
                        CreateAccess: FieldPermissionAccess.Allow,
                    },
                ],
            },
            {
                ID: 'f-secret',
                EntityID: companiesEntityId,
                Sequence: 5,
                Name: 'SecretToken',
                Encrypt: true,
                Type: 'nvarchar',
            },
        ],
    });

    companyMeta.GetUserPermisions = (user) => {
        const info = new EntityUserPermissionInfo();
        const roleIds = new Set((user?.UserRoles ?? []).map((r) => String(r.RoleID).toLowerCase()));
        if (roleIds.has(DATA_EXPLORER_WORLD.roles[0].ID.toLowerCase())) {
            info.CanRead = true;
            info.CanCreate = true;
            info.CanUpdate = true;
        } else if (roleIds.has(DATA_EXPLORER_WORLD.roles[1].ID.toLowerCase())) {
            info.CanRead = true;
        }
        return info;
    };

    const analystRecord = DATA_EXPLORER_WORLD.users[1];
    const analystUser = new UserInfo(null, {
        ID: analystRecord.ID,
        Name: analystRecord.Name,
        Email: analystRecord.Email,
        IsActive: true,
        Type: 'User',
        UserRoles: [{ RoleID: DATA_EXPLORER_WORLD.roles[1].ID, Role: DATA_EXPLORER_WORLD.roles[1].Name }],
    });

    return { companyMeta, analystUser };
}

describe('Cross-Stack ComponentSpec Viewing, Pure-TS Utility Parts & In-Realm FLS Bridge', () => {
    it('compiles pure-TS utility parts without div wrappers and executes exported helpers inside parent TSX', async () => {
        const Babel = require(path.join(REPO_ROOT, 'packages/React/runtime/node_modules/@babel/standalone'));
        const compiler = new ComponentCompiler({ cache: false, sourceMaps: false });
        compiler.setBabelInstance(Babel);

        const queryHelpersSpec = {
            name: 'ViewingQueryHelpers',
            language: 'ts',
            type: 'utility',
            code: `
                export type ViewingDisplayMode = 'grid' | 'cards' | 'kanban' | 'pivot';
                export function normalizeViewingMode(rawMode: string | undefined | null): ViewingDisplayMode {
                    const normalized = typeof rawMode === 'string' ? rawMode.trim().toLowerCase() : '';
                    if (normalized === 'cards' || normalized === 'kanban' || normalized === 'pivot') {
                        return normalized;
                    }
                    return 'grid';
                }
            `,
        };
        const filterHelpersSpec = {
            name: 'ViewingFilterHelpers',
            language: 'ts',
            type: 'utility',
            code: `
                export function summarizeFilterGroup(filter?: Record<string, unknown> | null): { ActiveCount: number } {
                    const list = Array.isArray(filter?.filters) ? filter.filters : [];
                    return { ActiveCount: list.length };
                }
            `,
        };

        assert.equal(ResolveComponentLanguage(queryHelpersSpec), 'ts');
        assert.equal(queryHelpersSpec.type, 'utility');
        assert.equal(ResolveComponentLanguage(filterHelpersSpec), 'ts');
        assert.equal(filterHelpersSpec.type, 'utility');

        const compiledQuery = await compiler.compile({
            componentName: queryHelpersSpec.name,
            componentCode: queryHelpersSpec.code,
            codeLanguage: 'ts',
            componentType: 'utility',
        });
        assert.equal(compiledQuery.success, true, compiledQuery.error?.message);

        const compiledFilter = await compiler.compile({
            componentName: filterHelpersSpec.name,
            componentCode: filterHelpersSpec.code,
            codeLanguage: 'ts',
            componentType: 'utility',
        });
        assert.equal(compiledFilter.success, true, compiledFilter.error?.message);

        const runtimeContext = { React: createMinimalReactStub(), ReactDOM: {}, libraries: {} };
        const qExports = compiledQuery.component.factory(runtimeContext);
        const fExports = compiledFilter.component.factory(runtimeContext);

        assert.equal(qExports[UTILITY_MODULE_MARKER], true);
        assert.equal(fExports[UTILITY_MODULE_MARKER], true);
        assert.equal(typeof qExports.normalizeViewingMode, 'function');
        assert.equal(qExports.normalizeViewingMode('KANBAN'), 'kanban');
        assert.equal(qExports.normalizeViewingMode('unknown'), 'grid');

        const compiledParent = await compiler.compile({
            componentName: 'ViewingHarness',
            componentCode: `
                function ViewingHarness({ filter, mode, components }: {
                    filter: Record<string, unknown>;
                    mode: string;
                    components: {
                        ViewingQueryHelpers: { normalizeViewingMode: (m?: string) => string };
                        ViewingFilterHelpers: { summarizeFilterGroup: (f?: Record<string, unknown> | null) => { ActiveCount: number } };
                    };
                }) {
                    const resolved = components.ViewingQueryHelpers.normalizeViewingMode(mode);
                    const count = components.ViewingFilterHelpers.summarizeFilterGroup(filter).ActiveCount;
                    return <section data-mode={resolved} data-count={count} />;
                }
            `,
            codeLanguage: 'tsx',
            dependencies: [
                { name: 'ViewingQueryHelpers', language: 'ts', type: 'utility' },
                { name: 'ViewingFilterHelpers', language: 'ts', type: 'utility' },
            ],
        });
        assert.equal(compiledParent.success, true, compiledParent.error?.message);
        const renderStubTree = (node) => {
            if (node && typeof node.tag === 'function') {
                return renderStubTree(node.tag({ ...(node.props ?? {}), children: node.children }));
            }
            return node;
        };
        const parentObj = compiledParent.component.factory(runtimeContext, undefined, {
            ViewingQueryHelpers: qExports,
            ViewingFilterHelpers: fExports,
        });
        const vdom = parentObj.component({
            mode: 'pivot',
            filter: { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Active' }] },
            components: { ViewingQueryHelpers: qExports, ViewingFilterHelpers: fExports },
        });
        assert.equal(vdom.tag, 'div');
        const innerVdom = renderStubTree(vdom.children[0]);
        assert.equal(innerVdom.tag, 'section');
        assert.equal(innerVdom.props['data-mode'], 'pivot');
        assert.equal(innerVdom.props['data-count'], 1);
    });

    it('verifies restored EntityDataGrid is pure JS for 6.2 compatibility and removed Generic/Viewing specs are absent (#8309)', async () => {
        const Babel = require(path.join(REPO_ROOT, 'packages/React/runtime/node_modules/@babel/standalone'));
        const edgSpec = loadMetadataSpec('metadata/components/spec/generic/entity-data-grid.spec.json');
        assert.equal(edgSpec.language, undefined, 'EntityDataGrid must remain pure JS (no language: tsx)');
        assert.deepEqual(
            (edgSpec.dependencies ?? []).map((d) => d.name),
            ['DataGrid', 'ExportableData'],
            'EntityDataGrid must depend only on DataGrid and ExportableData',
        );

        // Compile EntityDataGrid, DataGrid, SimpleChart, and ExportableData with Babel react preset ONLY (6.2 runtime)
        for (const slug of ['entity-data-grid', 'data-grid', 'simple-chart', 'exportable-data']) {
            const spec = loadMetadataSpec(`metadata/components/spec/generic/${slug}.spec.json`);
            const transformed = Babel.transform(spec.code, { presets: ['react'] });
            assert.ok(transformed?.code, `${slug}.js must compile under Babel react preset only`);
        }

        // Removed Generic/Viewing specs must not exist on disk
        for (const removed of [
            'viewing-query-helpers',
            'viewing-filter-helpers',
            'filter-pill-bar',
            'record-card-grid',
            'kanban-board',
            'pivot-matrix',
            'user-view-viewer',
        ]) {
            assert.equal(
                fs.existsSync(path.join(REPO_ROOT, `metadata/components/spec/generic/${removed}.spec.json`)),
                false,
                `Removed Generic/Viewing spec ${removed}.spec.json should not exist`,
            );
        }
    });

    it('enforces default-deny views, in-realm utilities.views FLS filtering, and world projection integrity', async () => {
        assert.ok(countSeededDataExplorerWorldRecords() >= 20);
        const { companyMeta, analystUser } = createWorldSecurityFixture();
        const deniedRead = Array.from(companyMeta.GetDeniedReadFields(analystUser));
        assert.ok(deniedRead.includes('description'), 'Analyst must be denied read on Description');
        assert.ok(deniedRead.includes('secrettoken'), 'Analyst must be denied read on SecretToken');

        assert.equal(IsViewAllowed({}, { entityName: 'MJ: Companies' }), false, 'Default-deny when dataRequirements.views is omitted');
        assert.equal(
            ValidateViewAllowlist([{ entityName: '*' }]).valid,
            false,
            'Wildcard entityName must fail view allowlist validation'
        );

        const sharedView = DATA_EXPLORER_WORLD.userViews[0];
        const rawViewInfo = {
            ID: sharedView.ID,
            Name: sharedView.Name,
            EntityID: companyMeta.ID,
            Entity: 'MJ: Companies',
            IsShared: true,
            IsDefault: true,
            UserID: sharedView.UserID,
            UserCanView: true,
            UserCanEdit: false,
            UserCanDelete: false,
            FilterState: {
                logic: 'and',
                filters: [
                    { field: 'Description', operator: 'contains', value: 'Secret' },
                    { field: 'Name', operator: 'startswith', value: 'Acme' },
                ],
            },
            GridState: {
                columnSettings: [
                    { Name: 'Name', DisplayName: 'Company Name' },
                    { Name: 'Description', DisplayName: 'Internal Description' },
                    { Name: 'SecretToken', DisplayName: 'Token' },
                ],
            },
        };
        const scrubbedView = StripDeniedFieldsFromUserViewInfo(rawViewInfo, new Set(deniedRead));
        assert.equal(scrubbedView.GridState.columnSettings.some((c) => c.Name === 'Description'), false);
        assert.equal(scrubbedView.GridState.columnSettings.some((c) => c.Name === 'SecretToken'), false);
        assert.equal(scrubbedView.GridState.columnSettings.some((c) => c.Name === 'Name'), true);

        const worldRows = DATA_EXPLORER_WORLD.companies.map((c) => ({
            ID: c.ID,
            Name: c.Name,
            Website: c.Website,
        }));

        const transport = {
            GetView: async () => scrubbedView,
            ListViewsForEntity: async () => [scrubbedView],
            ExecuteView: async () => ({
                View: scrubbedView,
                TotalRowCount: worldRows.length,
                EffectiveFilter: scrubbedView.FilterState,
                RunViewResult: {
                    Success: true,
                    Results: worldRows,
                    UserViewRunID: sharedView.ID,
                    RowCount: worldRows.length,
                    TotalRowCount: worldRows.length,
                    ExecutionTime: 3,
                    ErrorMessage: '',
                },
            }),
        };

        const utilitiesViews = CreateViewingUtilities(transport, analystUser);

        const execRes = await utilitiesViews.ExecuteView({ entityName: 'MJ: Companies', viewId: sharedView.ID });
        assert.equal(execRes.View.Name, sharedView.Name);
        assert.equal(execRes.TotalRowCount, worldRows.length);

        const pills = utilitiesViews.BuildFilterPills(rawViewInfo.FilterState, { DeniedFields: deniedRead });
        assert.equal(pills.some((p) => p.Field === 'Description'), false);
        assert.equal(pills.some((p) => p.Field === 'Name'), true);
    });
});
