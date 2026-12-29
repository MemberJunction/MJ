import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto, { randomUUID } from 'node:crypto';
import { COMMS_V2_WORLD, countSeededCommsV2WorldRecords } from '../world/comms-v2-world.mjs';
import {
    buildCommsV2EntityInfos,
    runCommsV2ConsentBridgeCheck,
    runCommsV2ConsentBridgeDbCheck,
} from './comms-v2-consent-bridge.check.mjs';
import { UserInfo } from '../../MJCore/dist/index.js';

function sha256(val) {
    return crypto.createHash('sha256').update(val, 'utf8').digest('hex');
}

function createCommsV2WorldProvider(platformKey) {
    const entities = buildCommsV2EntityInfos();
    const emailHash = (e) => sha256(e.toLowerCase());

    const tables = {
        Contacts: COMMS_V2_WORLD.contacts.map((c) => ({ ...c })),
        'MJ: Lists': [
            { ID: COMMS_V2_WORLD.lists.AudienceListID, Name: 'Q4 Launch Audience', EntityID: COMMS_V2_WORLD.entities.Contacts },
            { ID: COMMS_V2_WORLD.lists.HoldoutListID, Name: 'Split Test Holdout', EntityID: COMMS_V2_WORLD.entities.Contacts },
            { ID: COMMS_V2_WORLD.lists.SuppressionSourceListID, Name: 'Managed DNC Source', EntityID: COMMS_V2_WORLD.entities.Contacts },
        ],
        'MJ: List Details': [
            // Audience list members
            { ID: randomUUID(), ListID: COMMS_V2_WORLD.lists.AudienceListID, RecordID: 'c-101', Status: 'Active' },
            { ID: randomUUID(), ListID: COMMS_V2_WORLD.lists.AudienceListID, RecordID: 'c-102', Status: 'Active' },
            { ID: randomUUID(), ListID: COMMS_V2_WORLD.lists.AudienceListID, RecordID: 'c-103', Status: 'Active' },
            { ID: randomUUID(), ListID: COMMS_V2_WORLD.lists.AudienceListID, RecordID: 'c-104', Status: 'Active' },
            // Split Test holdout member
            { ID: randomUUID(), ListID: COMMS_V2_WORLD.lists.HoldoutListID, RecordID: 'c-102', Status: 'Active' },
            // Managed suppression list source: c-103 kept, c-104 newly added, c-101 removed
            { ID: randomUUID(), ListID: COMMS_V2_WORLD.lists.SuppressionSourceListID, RecordID: 'c-103', Status: 'Active' },
            { ID: randomUUID(), ListID: COMMS_V2_WORLD.lists.SuppressionSourceListID, RecordID: 'c-104', Status: 'Active' },
        ],
        'MJ: Communication Senders': COMMS_V2_WORLD.senders.map((s) => ({ ...s })),
        'MJ: Communication Sender Permissions': [],
        'MJ: Communication Sender Types': [],
        'MJ: Communication Sending Domains': [],
        'MJ: Communication Preferences': COMMS_V2_WORLD.preferences.map((p) => ({ ...p })),
        'MJ: Communication Principal Preferences': [],
        'MJ: Communication Consent Audit Logs': [],
        'MJ: Communication Runs': [],
        'MJ: Communication Logs': [],
        'MJ: Communication Activities': [],
        'MJ: Communication Provider Events': [],
        'MJ: Communication Endpoint Principals': [],
        'MJ: Communication Suppression Lists': [
            {
                ID: COMMS_V2_WORLD.lists.ManagedSuppressionListID,
                Name: 'Managed Suppression List',
                ListID: COMMS_V2_WORLD.lists.SuppressionSourceListID,
                Reason: 'Admin Block',
                CommunicationSenderID: COMMS_V2_WORLD.senders[0].ID,
                CommunicationPreferenceID: null,
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                AutoSync: true,
                LastSyncedAt: null,
                Status: 'Active',
            },
        ],
        'MJ: Communication Endpoints': [
            {
                ID: 'ep-human-c101',
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                NormalizedValue: 'elena.rodriguez@acme.example',
                ValueHash: emailHash('elena.rodriguez@acme.example'),
                Domain: 'acme.example',
                Status: 'Active',
                SoftBounceCount: 0,
                EndpointKind: 'Human',
                AgentProtocol: null,
                OwnerPrincipalEntityID: null,
                OwnerPrincipalRecordID: null,
                AgentMetadataJSON: null,
            },
            {
                ID: 'ep-human-c102',
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                NormalizedValue: 'marcus.chen@globex.example',
                ValueHash: emailHash('marcus.chen@globex.example'),
                Domain: 'globex.example',
                Status: 'Active',
                SoftBounceCount: 0,
                EndpointKind: 'Human',
                AgentProtocol: null,
                OwnerPrincipalEntityID: null,
                OwnerPrincipalRecordID: null,
                AgentMetadataJSON: null,
            },
            {
                ID: 'ep-human-c103',
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                NormalizedValue: 'priya.patel@initech.example',
                ValueHash: emailHash('priya.patel@initech.example'),
                Domain: 'initech.example',
                Status: 'Active',
                SoftBounceCount: 0,
                EndpointKind: 'Human',
                AgentProtocol: null,
                OwnerPrincipalEntityID: null,
                OwnerPrincipalRecordID: null,
                AgentMetadataJSON: null,
            },
            {
                ID: 'ep-human-c104',
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                NormalizedValue: 'david.kim@umbrella.example',
                ValueHash: emailHash('david.kim@umbrella.example'),
                Domain: 'umbrella.example',
                Status: 'Active',
                SoftBounceCount: 0,
                EndpointKind: 'Human',
                AgentProtocol: null,
                OwnerPrincipalEntityID: null,
                OwnerPrincipalRecordID: null,
                AgentMetadataJSON: null,
            },
            {
                ID: 'ep-agent-blocked',
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                NormalizedValue: 'agent-blocked@meridian.example',
                ValueHash: emailHash('agent-blocked@meridian.example'),
                Domain: 'meridian.example',
                Status: 'Active',
                SoftBounceCount: 0,
                EndpointKind: 'Agent',
                AgentProtocol: 'A2A',
                OwnerPrincipalEntityID: COMMS_V2_WORLD.entities.Contacts,
                OwnerPrincipalRecordID: 'c-105',
                AgentMetadataJSON: JSON.stringify({ PreferDualFormat: true }),
            },
            {
                ID: 'ep-agent-allowed',
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                NormalizedValue: 'agent-allowed@meridian.example',
                ValueHash: emailHash('agent-allowed@meridian.example'),
                Domain: 'meridian.example',
                Status: 'Active',
                SoftBounceCount: 0,
                EndpointKind: 'Agent',
                AgentProtocol: 'A2A',
                OwnerPrincipalEntityID: COMMS_V2_WORLD.entities.Contacts,
                OwnerPrincipalRecordID: 'c-106',
                AgentMetadataJSON: JSON.stringify({
                    AgentCardURL: 'https://agent.meridian.example/.well-known/agent.json',
                    PreferDualFormat: true,
                }),
            },
        ],
        'MJ: Communication Suppressions': [
            {
                ID: 'supp-manual-admin',
                CommunicationEndpointID: null,
                EntityID: COMMS_V2_WORLD.entities.Contacts,
                RecordID: 'c-101',
                CommunicationSenderID: COMMS_V2_WORLD.senders[0].ID,
                CommunicationPreferenceID: null,
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                Reason: 'Admin Block',
                Source: 'Admin',
                Status: 'Active',
                EffectiveAt: new Date('2026-11-01T00:00:00Z'),
                ExpiresAt: null,
                RevokedAt: null,
                CommunicationSuppressionListID: null,
            },
            {
                ID: 'supp-user-unsub',
                CommunicationEndpointID: 'ep-human-c101',
                EntityID: COMMS_V2_WORLD.entities.Contacts,
                RecordID: 'c-101',
                CommunicationSenderID: COMMS_V2_WORLD.senders[0].ID,
                CommunicationPreferenceID: null,
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                Reason: 'User Unsubscribe',
                Source: 'Preference Center',
                Status: 'Active',
                EffectiveAt: new Date('2026-11-02T00:00:00Z'),
                ExpiresAt: null,
                RevokedAt: null,
                CommunicationSuppressionListID: null,
            },
            {
                ID: 'supp-hard-bounce',
                CommunicationEndpointID: 'ep-human-c101',
                EntityID: null,
                RecordID: null,
                CommunicationSenderID: null,
                CommunicationPreferenceID: null,
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                Reason: 'Hard Bounce',
                Source: 'Provider Webhook',
                Status: 'Active',
                EffectiveAt: new Date('2026-11-03T00:00:00Z'),
                ExpiresAt: null,
                RevokedAt: null,
                CommunicationSuppressionListID: null,
            },
            {
                ID: 'supp-other-list',
                CommunicationEndpointID: null,
                EntityID: COMMS_V2_WORLD.entities.Contacts,
                RecordID: 'c-101',
                CommunicationSenderID: null,
                CommunicationPreferenceID: null,
                BaseMessageTypeID: null,
                Reason: 'Admin Block',
                Source: 'Admin',
                Status: 'Active',
                EffectiveAt: new Date('2026-11-04T00:00:00Z'),
                ExpiresAt: null,
                RevokedAt: null,
                CommunicationSuppressionListID: COMMS_V2_WORLD.lists.OtherManagedSuppressionListID,
            },
            {
                ID: 'supp-owned-kept',
                CommunicationEndpointID: null,
                EntityID: COMMS_V2_WORLD.entities.Contacts,
                RecordID: 'c-103',
                CommunicationSenderID: COMMS_V2_WORLD.senders[0].ID,
                CommunicationPreferenceID: null,
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                Reason: 'Admin Block',
                Source: 'Admin',
                Status: 'Active',
                EffectiveAt: new Date('2026-11-05T00:00:00Z'),
                ExpiresAt: null,
                RevokedAt: null,
                CommunicationSuppressionListID: COMMS_V2_WORLD.lists.ManagedSuppressionListID,
            },
            {
                ID: 'supp-owned-removed',
                CommunicationEndpointID: null,
                EntityID: COMMS_V2_WORLD.entities.Contacts,
                RecordID: 'c-101',
                CommunicationSenderID: COMMS_V2_WORLD.senders[0].ID,
                CommunicationPreferenceID: null,
                BaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                Reason: 'Admin Block',
                Source: 'Admin',
                Status: 'Active',
                EffectiveAt: new Date('2026-11-05T00:00:00Z'),
                ExpiresAt: null,
                RevokedAt: null,
                CommunicationSuppressionListID: COMMS_V2_WORLD.lists.ManagedSuppressionListID,
            },
        ],
    };

    const recordedSql = [];

    const makeEntityProxy = (entityName, row) => {
        const state = { ...row };
        const entity = {
            LatestResult: { CompleteMessage: '' },
            EntityInfo: entities.find((e) => e.Name === entityName) ?? null,
            NewRecord() {
                for (const key of Object.keys(state)) delete state[key];
                return true;
            },
            async Load(id) {
                const list = tables[entityName] ?? [];
                const found = list.find((r) => String(r.ID).toLowerCase() === String(id).toLowerCase());
                if (!found) return false;
                for (const key of Object.keys(state)) delete state[key];
                Object.assign(state, found);
                return true;
            },
            Get(field) {
                return state[field] === undefined ? null : state[field];
            },
            Set(field, value) {
                state[field] = value;
            },
            GetAll() {
                return { ...state };
            },
            async Save() {
                const list = tables[entityName] ?? (tables[entityName] = []);
                if (!state.ID) state.ID = randomUUID();
                const idx = list.findIndex((r) => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                if (idx >= 0) {
                    list[idx] = { ...state };
                } else {
                    list.push({ ...state });
                }
                return true;
            },
            async Delete() {
                const list = tables[entityName] ?? [];
                const idx = list.findIndex((r) => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                if (idx >= 0) list.splice(idx, 1);
                return true;
            },
        };
        return new Proxy(entity, {
            get(target, prop) {
                if (prop in target) return target[prop];
                return state[prop] === undefined ? null : state[prop];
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

    const matchesFilter = (row, filter) => {
        if (!filter || !filter.trim()) return true;
        // Split top-level OR / AND clauses cleanly for test queries
        const orGroups = splitTopLevel(filter, 'OR');
        return orGroups.some((orPart) => {
            const andTerms = splitTopLevel(orPart, 'AND');
            return andTerms.every((term) => evalTerm(row, term.trim()));
        });
    };

    const splitTopLevel = (expr, keyword) => {
        const parts = [];
        let depth = 0;
        let inQuotes = false;
        let start = 0;
        const upper = expr.toUpperCase();
        const kw = ` ${keyword} `;
        for (let i = 0; i < expr.length; i++) {
            const ch = expr[i];
            if (ch === "'") inQuotes = !inQuotes;
            else if (!inQuotes && ch === '(') depth++;
            else if (!inQuotes && ch === ')') depth--;
            if (!inQuotes && depth === 0 && upper.startsWith(kw, i)) {
                parts.push(expr.slice(start, i));
                i += kw.length - 1;
                start = i + 1;
            }
        }
        parts.push(expr.slice(start));
        return parts;
    };

    const evalTerm = (row, term) => {
        if (term.startsWith('(') && term.endsWith(')')) {
            return matchesFilter(row, term.slice(1, -1));
        }
        const isNullMatch = /^([A-Za-z_]\w*)\s+IS\s+NULL$/i.exec(term);
        if (isNullMatch) {
            const v = row[isNullMatch[1]];
            return v === null || v === undefined;
        }
        const isNotNullMatch = /^([A-Za-z_]\w*)\s+IS\s+NOT\s+NULL$/i.exec(term);
        if (isNotNullMatch) {
            const v = row[isNotNullMatch[1]];
            return v !== null && v !== undefined;
        }
        const inMatch = /^([A-Za-z_]\w*)\s+IN\s*\((.+)\)$/i.exec(term);
        if (inMatch) {
            const col = inMatch[1];
            const vals = inMatch[2]
                .split(',')
                .map((s) => s.trim().replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase());
            const actual = row[col];
            return actual != null && vals.includes(String(actual).toLowerCase());
        }
        const eqMatch = /^([A-Za-z_]\w*)\s*=\s*(.+)$/i.exec(term);
        if (eqMatch) {
            const col = eqMatch[1];
            const rawVal = eqMatch[2].trim();
            const actual = row[col];
            if (rawVal.startsWith("'") && rawVal.endsWith("'")) {
                const expected = rawVal.slice(1, -1).replace(/''/g, "'");
                return actual != null && String(actual).toLowerCase() === expected.toLowerCase();
            }
            if (typeof actual === 'boolean') {
                return (actual ? 1 : 0) === Number(rawVal);
            }
            return Number(actual) === Number(rawVal);
        }
        return true;
    };

    const provider = {
        Tables: tables,
        RecordedSql: recordedSql,
        Entities: entities,
        PlatformKey: platformKey,
        ProviderType: 'Database',
        MJCoreSchemaName: '__mj',
        InstanceConnectionString: `comms-v2-memory-${platformKey}-${randomUUID()}`,
        CurrentUser: new UserInfo(null, {
            ID: COMMS_V2_WORLD.users[0].ID,
            Name: COMMS_V2_WORLD.users[0].Name,
            Email: COMMS_V2_WORLD.users[0].Email,
            Type: 'Owner',
            IsActive: true,
            UserRoles: [
                {
                    UserID: COMMS_V2_WORLD.users[0].ID,
                    RoleID: '99990000-0000-4000-8000-000000000001',
                    Role: 'Administrator',
                },
            ],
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
            return makeEntityProxy(entityName, {});
        },
        async RunView(params) {
            const rows = (tables[params.EntityName] ?? []).filter((r) => matchesFilter(r, params.ExtraFilter));
            const limited = params.MaxRows ? rows.slice(0, params.MaxRows) : rows;
            const results =
                params.ResultType === 'entity_object'
                    ? limited.map((r) => makeEntityProxy(params.EntityName, r))
                    : limited.map((r) => ({ ...r }));
            return { Success: true, Results: results, TotalRowCount: results.length, RowCount: results.length };
        },
        async RunViews(paramsList) {
            return Promise.all(paramsList.map((p) => provider.RunView(p)));
        },
        async ExecuteSQL(sql, parameters = [], opts = {}) {
            recordedSql.push({ sql, params: parameters, description: opts?.description });
            if (opts?.description?.includes('backdate stale log')) {
                const logId = String(parameters[0] ?? '').toLowerCase();
                const row = (tables['MJ: Communication Logs'] ?? []).find(
                    (l) => String(l.ID).toLowerCase() === logId,
                );
                if (row) {
                    row.__mj_UpdatedAt = new Date(Date.now() - 30 * 60_000);
                }
                return [];
            }
            if (opts?.description === 'CommunicationSendService.tryAtomicClaimLog') {
                const logId = String(parameters[0] ?? '').toLowerCase();
                const reclaimStale = Number(parameters[1]) === 1;
                const nowUtc = typeof parameters[2] === 'string' ? new Date(parameters[2]) : new Date();
                const staleCutoff =
                    typeof parameters[3] === 'string'
                        ? new Date(parameters[3])
                        : new Date(Date.now() - Number(parameters[2] ?? 15) * 60_000);
                const row = (tables['MJ: Communication Logs'] ?? []).find(
                    (l) => String(l.ID).toLowerCase() === logId,
                );
                if (!row) return [];
                const canClaim =
                    row.Status === 'Pending' ||
                    row.Status === 'Failed' ||
                    (reclaimStale &&
                        row.Status === 'In-Progress' &&
                        !row.ProviderMessageID &&
                        row.__mj_UpdatedAt &&
                        new Date(row.__mj_UpdatedAt) < staleCutoff);
                if (!canClaim) return [];
                row.Status = 'In-Progress';
                row.__mj_UpdatedAt = nowUtc;
                return [{ ID: row.ID }];
            }
            if (opts?.description === 'CommunicationSendService.claimDueDeferredLogs') {
                const cutoff = parameters[1] ? new Date(String(parameters[1])) : new Date();
                const due = (tables['MJ: Communication Logs'] ?? [])
                    .filter((l) => l.Status === 'Pending' && l.Direction === 'Sending' && l.ScheduledAt && new Date(l.ScheduledAt) <= cutoff)
                    .slice(0, Number(parameters[0]));
                for (const l of due) {
                    l.Status = 'In-Progress';
                    l.__mj_UpdatedAt = cutoff;
                }
                return due.map((l) => ({ ID: l.ID }));
            }
            return [];
        },
    };

    return provider;
}

describe('Cross-Stack Comms V2 & ConsentBridge Integration Check (Dual-DBMS)', () => {
    it('passes all 6 cross-stack Comms V2 & ConsentBridge assertions on SQL Server', async () => {
        assert.ok(countSeededCommsV2WorldRecords() >= 10);
        const provider = createCommsV2WorldProvider('sqlserver');
        const report = await runCommsV2ConsentBridgeCheck(provider);
        assert.equal(report.passed, true);
        assert.equal(report.platform, 'sqlserver');
        assert.equal(report.assertionsPassed, 6);
        const claimSql = provider.RecordedSql.find((c) => c.description === 'CommunicationSendService.claimDueDeferredLogs');
        assert.ok(claimSql, 'SQL Server claimDueDeferredLogs SQL must execute');
        assert.ok(claimSql.sql.includes('WITH (UPDLOCK, READPAST)'), 'SQL Server claim must use UPDLOCK, READPAST');
        assert.ok(claimSql.sql.includes("WHERE target.Status = 'Pending'"), 'SQL Server claim must guard target.Status = Pending');
    });

    it('passes all 6 cross-stack Comms V2 & ConsentBridge assertions on PostgreSQL', async () => {
        const provider = createCommsV2WorldProvider('postgresql');
        const report = await runCommsV2ConsentBridgeCheck(provider);
        assert.equal(report.passed, true);
        assert.equal(report.platform, 'postgresql');
        assert.equal(report.assertionsPassed, 6);
        const claimSql = provider.RecordedSql.find((c) => c.description === 'CommunicationSendService.claimDueDeferredLogs');
        assert.ok(claimSql, 'PostgreSQL claimDueDeferredLogs SQL must execute');
        assert.ok(claimSql.sql.includes('FOR UPDATE SKIP LOCKED'), 'PostgreSQL claim must use FOR UPDATE SKIP LOCKED');
        assert.ok(claimSql.sql.includes('target."Status" = \'Pending\''), 'PostgreSQL claim must guard target.Status = Pending');
    });

    it('in-memory simulation: exercises runCommsV2ConsentBridgeDbCheck end-to-end on PostgreSQL dialect', async () => {
        const pgProvider = createCommsV2WorldProvider('postgresql');
        const usersEntityId = '55555555-5555-4555-8555-5555555555ff';
        const { EntityInfo } = await import('../../MJCore/dist/index.js');
        const makeExtraEntity = (id, name) =>
            new EntityInfo({
                ID: id,
                Name: name,
                DisplayName: name,
                Status: 'Active',
                EntityFields: [
                    { ID: `${id}-pk`, EntityID: id, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', ReadOnly: false, AllowUpdateAPI: true },
                ],
                EntityPermissions: [
                    {
                        EntityID: id,
                        RoleID: '99990000-0000-4000-8000-000000000001',
                        Role: 'Administrator',
                        CanRead: true,
                        CanCreate: true,
                        CanUpdate: true,
                        CanDelete: true,
                    },
                ],
            });
        const extraEntities = [
            [usersEntityId, 'MJ: Users'],
            ['55555555-5555-4555-8555-5555555555f1', 'MJ: Communication Providers'],
            ['55555555-5555-4555-8555-5555555555f2', 'MJ: Communication Provider Message Types'],
            ['55555555-5555-4555-8555-5555555555f3', 'MJ: Communication Base Message Types'],
            ['55555555-5555-4555-8555-5555555555f4', 'MJ: Entity Communication Message Types'],
            ['55555555-5555-4555-8555-5555555555f5', 'MJ: Entity Communication Fields'],
            ['55555555-5555-4555-8555-5555555555f6', 'MJ: Communication Principals'],
            ['55555555-5555-4555-8555-5555555555f7', 'MJ: Communication Sender Types'],
            ['55555555-5555-4555-8555-5555555555f8', 'MJ: Jurisdictions'],
            ['55555555-5555-4555-8555-5555555555f9', 'MJ: Jurisdiction Members'],
            ['55555555-5555-4555-8555-5555555555fa', 'MJ: Communication Compliance Regimes'],
            ['55555555-5555-4555-8555-5555555555fb', 'MJ: Communication Compliance Rule Types'],
            ['55555555-5555-4555-8555-5555555555fc', 'MJ: Communication Compliance Regime Rules'],
            ['55555555-5555-4555-8555-5555555555fd', 'MJ: Communication Compliance Regime Jurisdictions'],
            ['55555555-5555-4555-8555-5555555555fe', 'MJ: Communication Suppression Policies'],
        ];
        pgProvider.Entities.push(...extraEntities.map(([id, name]) => makeExtraEntity(id, name)));
        pgProvider.Tables['MJ: Users'] = [
            { ID: COMMS_V2_WORLD.users[0].ID, Name: 'Admin A', Email: 'admin-a@meridian.example', Type: 'Owner', IsActive: true },
            { ID: '66666666-6666-4666-8666-666666666667', Name: 'Admin B', Email: 'admin-b@meridian.example', Type: 'User', IsActive: true },
        ];
        pgProvider.Tables['MJ: Communication Base Message Types'] = [
            { ID: COMMS_V2_WORLD.channels.Email, Name: 'Email', Type: 'Email' },
        ];
        pgProvider.Tables['MJ: Communication Providers'] = [
            {
                ID: COMMS_V2_WORLD.providers.PrimaryEmail,
                Name: 'SendGrid',
                Status: 'Active',
                SupportsSending: true,
                RequireVerifiedDomain: false,
                DeliveryGuarantee: 'At Most Once',
                MessageTypes: [
                    {
                        ID: COMMS_V2_WORLD.providers.PrimaryEmailMessageType,
                        Name: 'Email',
                        CommunicationProviderID: COMMS_V2_WORLD.providers.PrimaryEmail,
                        CommunicationBaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
                    },
                ],
            },
        ];
        pgProvider.Tables['MJ: Communication Provider Message Types'] = [
            {
                ID: COMMS_V2_WORLD.providers.PrimaryEmailMessageType,
                Name: 'Email',
                CommunicationProviderID: COMMS_V2_WORLD.providers.PrimaryEmail,
                CommunicationBaseMessageTypeID: COMMS_V2_WORLD.channels.Email,
            },
        ];
        pgProvider.Tables['MJ: Communication Senders'] = [
            {
                ...COMMS_V2_WORLD.senders[0],
                Name: 'Default Organization',
            },
        ];

        const { CommunicationEngineBase } = await import('../../Communication/base-types/dist/index.js');
        CommunicationEngineBase.Instance['_loaded'] = false;
        CommunicationEngineBase.Instance['_provider'] = undefined;

        const report = await runCommsV2ConsentBridgeDbCheck(pgProvider);
        assert.equal(report.passed, true);
        assert.equal(report.platform, 'postgresql');
        assert.equal(report.assertionsPassed, 6);
        const claimSql = pgProvider.RecordedSql.find((c) => c.description === 'CommunicationSendService.claimDueDeferredLogs');
        assert.ok(claimSql, 'PostgreSQL claimDueDeferredLogs SQL must execute');
        assert.equal(claimSql.sql.toUpperCase().includes('GETUTCDATE'), false);
        assert.ok(claimSql.sql.includes('$2::timestamptz'), 'PostgreSQL deferral sweep must use $2::timestamptz');
        assert.ok(claimSql.sql.includes('FOR UPDATE SKIP LOCKED'), 'PostgreSQL deferral sweep must use FOR UPDATE SKIP LOCKED');
        assert.ok(claimSql.sql.includes('target."Status" = \'Pending\''), 'PostgreSQL deferral sweep must guard target.Status = Pending');
        const staleClaimSql = pgProvider.RecordedSql.find((c) => c.description === 'CommunicationSendService.tryAtomicClaimLog');
        assert.ok(staleClaimSql, 'PostgreSQL tryAtomicClaimLog SQL must execute');
        assert.equal(staleClaimSql.sql.toUpperCase().includes('GETUTCDATE'), false);
        assert.ok(staleClaimSql.sql.includes('CURRENT_TIMESTAMP'), 'PostgreSQL stale claim must use DB clock CURRENT_TIMESTAMP');
        assert.ok(
            staleClaimSql.sql.includes("CURRENT_TIMESTAMP - ($3 * INTERVAL '1 minute')"),
            'PostgreSQL stale claim must compute cutoff using INTERVAL',
        );
    });

    it('in-memory simulation: exercises runCommsV2ConsentBridgeDbCheck end-to-end on SQL Server dialect with uppercase UUIDs', async () => {
        const sqlProvider = createCommsV2WorldProvider('sqlserver');
        const usersEntityId = '55555555-5555-4555-8555-5555555555FE';
        const { EntityInfo } = await import('../../MJCore/dist/index.js');
        const makeExtraEntity = (id, name) =>
            new EntityInfo({
                ID: id,
                Name: name,
                DisplayName: name,
                Status: 'Active',
                EntityFields: [
                    { ID: `${id}-pk`, EntityID: id, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', ReadOnly: false, AllowUpdateAPI: true },
                ],
                EntityPermissions: [
                    {
                        EntityID: id,
                        RoleID: '99990000-0000-4000-8000-000000000001',
                        Role: 'Administrator',
                        CanRead: true,
                        CanCreate: true,
                        CanUpdate: true,
                        CanDelete: true,
                    },
                ],
            });
        const extraEntities = [
            [usersEntityId, 'MJ: Users'],
            ['55555555-5555-4555-8555-5555555555E1', 'MJ: Communication Providers'],
            ['55555555-5555-4555-8555-5555555555E2', 'MJ: Communication Provider Message Types'],
            ['55555555-5555-4555-8555-5555555555E3', 'MJ: Communication Base Message Types'],
            ['55555555-5555-4555-8555-5555555555E4', 'MJ: Entity Communication Message Types'],
            ['55555555-5555-4555-8555-5555555555E5', 'MJ: Entity Communication Fields'],
            ['55555555-5555-4555-8555-5555555555E6', 'MJ: Communication Principals'],
            ['55555555-5555-4555-8555-5555555555E7', 'MJ: Communication Sender Types'],
            ['55555555-5555-4555-8555-5555555555E8', 'MJ: Jurisdictions'],
            ['55555555-5555-4555-8555-5555555555E9', 'MJ: Jurisdiction Members'],
            ['55555555-5555-4555-8555-5555555555EA', 'MJ: Communication Compliance Regimes'],
            ['55555555-5555-4555-8555-5555555555EB', 'MJ: Communication Compliance Rule Types'],
            ['55555555-5555-4555-8555-5555555555EC', 'MJ: Communication Compliance Regime Rules'],
            ['55555555-5555-4555-8555-5555555555ED', 'MJ: Communication Compliance Regime Jurisdictions'],
            ['55555555-5555-4555-8555-5555555555EE', 'MJ: Communication Suppression Policies'],
        ];
        sqlProvider.Entities.push(...extraEntities.map(([id, name]) => makeExtraEntity(id, name)));
        // SQL Server returns uniqueidentifier primary keys in uppercase hex.
        sqlProvider.Tables['MJ: Users'] = [
            { ID: 'B6210000-ABCD-4FFF-8AAA-1234567890A1', Name: 'Admin Upper A', Email: 'admin-upper-a@meridian.example', Type: 'Owner', IsActive: true },
            { ID: 'B6210000-ABCD-4FFF-8AAA-1234567890A2', Name: 'Admin Upper B', Email: 'admin-upper-b@meridian.example', Type: 'User', IsActive: true },
        ];
        sqlProvider.Tables['MJ: Communication Base Message Types'] = [
            { ID: COMMS_V2_WORLD.channels.Email.toUpperCase(), Name: 'Email', Type: 'Email' },
        ];
        sqlProvider.Tables['MJ: Communication Providers'] = [
            {
                ID: COMMS_V2_WORLD.providers.PrimaryEmail.toUpperCase(),
                Name: 'SendGrid',
                Status: 'Active',
                SupportsSending: true,
                RequireVerifiedDomain: false,
                DeliveryGuarantee: 'At Most Once',
                MessageTypes: [
                    {
                        ID: COMMS_V2_WORLD.providers.PrimaryEmailMessageType.toUpperCase(),
                        Name: 'Email',
                        CommunicationProviderID: COMMS_V2_WORLD.providers.PrimaryEmail.toUpperCase(),
                        CommunicationBaseMessageTypeID: COMMS_V2_WORLD.channels.Email.toUpperCase(),
                    },
                ],
            },
        ];
        sqlProvider.Tables['MJ: Communication Provider Message Types'] = [
            {
                ID: COMMS_V2_WORLD.providers.PrimaryEmailMessageType.toUpperCase(),
                Name: 'Email',
                CommunicationProviderID: COMMS_V2_WORLD.providers.PrimaryEmail.toUpperCase(),
                CommunicationBaseMessageTypeID: COMMS_V2_WORLD.channels.Email.toUpperCase(),
            },
        ];
        sqlProvider.Tables['MJ: Communication Senders'] = [
            {
                ...COMMS_V2_WORLD.senders[0],
                ID: COMMS_V2_WORLD.senders[0].ID.toUpperCase(),
                CommunicationProviderID: COMMS_V2_WORLD.providers.PrimaryEmail.toUpperCase(),
                Name: 'Default Organization',
            },
        ];

        const { CommunicationEngineBase } = await import('../../Communication/base-types/dist/index.js');
        CommunicationEngineBase.Instance['_loaded'] = false;
        CommunicationEngineBase.Instance['_provider'] = undefined;

        const report = await runCommsV2ConsentBridgeDbCheck(sqlProvider);
        assert.equal(report.passed, true);
        assert.equal(report.platform, 'sqlserver');
        assert.equal(report.assertionsPassed, 6);
        const claimSql = sqlProvider.RecordedSql.find((c) => c.description === 'CommunicationSendService.claimDueDeferredLogs');
        assert.ok(claimSql, 'SQL Server claimDueDeferredLogs SQL must execute');
        assert.equal(claimSql.sql.toUpperCase().includes('GETUTCDATE'), false);
        assert.ok(claimSql.sql.includes('WITH (UPDLOCK, READPAST)'), 'SQL Server deferral sweep must use UPDLOCK, READPAST');
        assert.ok(claimSql.sql.includes("WHERE target.Status = 'Pending'"), 'SQL Server deferral sweep must guard target.Status = Pending');
        const staleClaimSql = sqlProvider.RecordedSql.find((c) => c.description === 'CommunicationSendService.tryAtomicClaimLog');
        assert.ok(staleClaimSql, 'SQL Server tryAtomicClaimLog SQL must execute');
        assert.equal(staleClaimSql.sql.toUpperCase().includes('GETUTCDATE'), false);
        assert.ok(staleClaimSql.sql.includes('SYSDATETIMEOFFSET()'), 'SQL Server stale claim must use DB clock SYSDATETIMEOFFSET()');
    });
});
