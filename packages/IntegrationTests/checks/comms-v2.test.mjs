import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { COMMS_V2_WORLD, countSeededCommsV2WorldRecords } from '../world/comms-v2-world.mjs';
import { runCommsV2CrossStackCheck } from './comms-v2.check.mjs';
import { EntityInfo, SetProvider, UserInfo } from '../../MJCore/dist/index.js';
import { MJGlobal } from '../../MJGlobal/dist/index.js';
import {
    BaseCommunicationPrincipal,
    BaseCommunicationProvider,
    CommunicationEngineBase,
    MessageResult,
} from '../../Communication/base-types/dist/index.js';
import { CommunicationEngine, ComputeEndpointHash } from '../../Communication/engine/dist/index.js';

let activeSendHandler = null;
class IntegrationMockESPProvider extends BaseCommunicationProvider {
    async SendSingleMessage(msg) {
        if (!activeSendHandler) throw new Error('No activeSendHandler configured');
        return activeSendHandler(msg);
    }
    async GetMessages() { return { Success: true, Messages: [] }; }
    async ForwardMessage() { return { Success: false }; }
    async ReplyToMessage() { return { Success: false }; }
}
MJGlobal.Instance.ClassFactory.Register(BaseCommunicationProvider, IntegrationMockESPProvider, 'IntegrationMockESP');

class IntegrationPrincipalDriver extends BaseCommunicationPrincipal {
    async ResolveEndpoints(records, channelID) {
        const map = new Map();
        for (const rec of records) {
            const contact = COMMS_V2_WORLD.contacts.find((c) => c.ID === rec.RecordID);
            if (contact) {
                map.set(`${rec.EntityID.toLowerCase()}:${rec.RecordID}`, [
                    {
                        CommunicationEndpointID: `ep-${contact.ID}`,
                        ChannelID: channelID,
                        NormalizedValue: contact.Email,
                        ValueHash: ComputeEndpointHash(contact.Email),
                        RawValue: contact.Email,
                    },
                ]);
            }
        }
        return map;
    }
    async ResolveJurisdiction() {
        return new Map();
    }
    async ResolveAttributes(records) {
        const map = new Map();
        for (const rec of records) {
            const contact = COMMS_V2_WORLD.contacts.find((c) => c.ID === rec.RecordID);
            if (contact) map.set(`${rec.EntityID.toLowerCase()}:${rec.RecordID}`, { FullName: contact.Name });
        }
        return map;
    }
}

MJGlobal.Instance.ClassFactory.Register(
    BaseCommunicationPrincipal,
    IntegrationPrincipalDriver,
    'IntegrationCommsPrincipalDriver',
);

function createDualDbmsCommsWorldProvider(platformKey) {
    const makeEntityInfo = (id, name, fields = []) =>
        new EntityInfo({
            ID: id,
            Name: name,
            DisplayName: name,
            Status: 'Active',
            EntityFields: [
                { ID: `${id}-pk`, EntityID: id, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
                ...fields.map((f, idx) => ({ ID: `${id}-f${idx}`, EntityID: id, Name: f, Type: 'nvarchar' })),
            ],
            EntityPermissions: [
                {
                    ID: `${id}-perm`,
                    EntityID: id,
                    RoleID: COMMS_V2_WORLD.roles[0].ID,
                    RoleName: COMMS_V2_WORLD.roles[0].Name,
                    CanRead: true,
                    CanCreate: true,
                    CanUpdate: true,
                    CanDelete: true,
                },
            ],
        });

    const contactsEntity = makeEntityInfo(COMMS_V2_WORLD.entities.Contacts, 'Contacts', ['Email', 'Name', 'Segment']);
    const callerUser = new UserInfo(null, {
        ID: COMMS_V2_WORLD.users[0].ID,
        Name: COMMS_V2_WORLD.users[0].Name,
        Email: COMMS_V2_WORLD.users[0].Email,
        Type: 'Owner',
        IsActive: true,
        UserRoles: [{ UserID: COMMS_V2_WORLD.users[0].ID, RoleID: COMMS_V2_WORLD.roles[0].ID, Role: COMMS_V2_WORLD.roles[0].Name }],
    });

    const fixedSchedule = new Date('2026-09-10T11:30:00Z');
    const tables = {
        Contacts: COMMS_V2_WORLD.contacts.map((c) => ({ ...c })),
        'MJ: Communication Base Message Types': COMMS_V2_WORLD.channels.map((c) => ({ ...c })),
        'MJ: Communication Providers': COMMS_V2_WORLD.providers.map((p) => ({ ...p })),
        'MJ: Communication Provider Message Types': COMMS_V2_WORLD.providerMessageTypes.map((pm) => ({ ...pm })),
        'MJ: Communication Senders': COMMS_V2_WORLD.senders.map((s) => ({ ...s })),
        'MJ: Communication Sender Permissions': [
            {
                ID: 'sp-1',
                CommunicationSenderID: COMMS_V2_WORLD.senders[0].ID,
                RoleID: COMMS_V2_WORLD.roles[0].ID,
                UserID: null,
                PermissionLevel: 'Send',
                Status: 'Active',
            },
        ],
        'MJ: Communication Preferences': COMMS_V2_WORLD.preferences.map((p) => ({ ...p })),
        'MJ: Communication Principals': [
            { ID: 'cp-1', EntityID: COMMS_V2_WORLD.entities.Contacts, Status: 'Active', DriverClass: 'IntegrationCommsPrincipalDriver' },
        ],
        'MJ: Communication Principal Preferences': [
            {
                ID: 'cpp-alice-optout',
                EntityID: COMMS_V2_WORLD.entities.Contacts,
                RecordID: 'contact-alice',
                CommunicationPreferenceID: COMMS_V2_WORLD.preferences[0].ID,
                CommunicationSenderID: null,
                State: 'Opted Out',
                ConsentSource: 'Preference Center',
                ConsentAt: new Date('2026-07-01T00:00:00Z'),
            },
        ],
        'MJ: Communication Endpoints': [
            ...COMMS_V2_WORLD.contacts.map((c) => ({
                ID: `ep-${c.ID}`,
                BaseMessageTypeID: COMMS_V2_WORLD.channels[0].ID,
                NormalizedValue: c.Email,
                ValueHash: ComputeEndpointHash(c.Email),
                Status: 'Active',
                SoftBounceCount: 0,
                EndpointKind: 'Human',
            })),
            ...COMMS_V2_WORLD.agentEndpoints.map((a) => ({
                ID: a.ID,
                BaseMessageTypeID: COMMS_V2_WORLD.channels[0].ID,
                NormalizedValue: a.Address,
                ValueHash: ComputeEndpointHash(a.Address),
                Status: 'Active',
                SoftBounceCount: 0,
                EndpointKind: a.EndpointKind,
                AgentProtocol: a.AgentProtocol,
                OwnerPrincipalEntityID: a.OwnerPrincipalEntityID,
                OwnerPrincipalRecordID: a.OwnerPrincipalRecordID,
                AgentMetadataJSON: JSON.stringify({ AgentCardURL: a.AgentCardURL, PreferDualFormat: true }),
            })),
        ],
        'MJ: Communication Suppressions': [
            {
                ID: 'sup-hb-1',
                CommunicationEndpointID: 'ep-contact-dave',
                EntityID: COMMS_V2_WORLD.entities.Contacts,
                RecordID: 'contact-dave',
                Reason: 'Hard Bounce',
                Source: 'Provider Webhook',
                Status: 'Active',
                EffectiveAt: new Date('2026-01-01T00:00:00Z'),
                CommunicationSuppressionListID: null,
            },
            {
                ID: 'sup-unsub-1',
                CommunicationEndpointID: 'ep-contact-eve',
                EntityID: COMMS_V2_WORLD.entities.Contacts,
                RecordID: 'contact-eve',
                Reason: 'User Unsubscribe',
                Source: 'Preference Center',
                Status: 'Active',
                EffectiveAt: new Date('2026-02-01T00:00:00Z'),
                CommunicationSuppressionListID: null,
            },
            {
                ID: 'sup-admin-manual-1',
                EntityID: COMMS_V2_WORLD.entities.Contacts,
                RecordID: 'contact-eve',
                CommunicationEndpointID: null,
                Reason: 'Admin Block',
                Source: 'Admin',
                Status: 'Active',
                EffectiveAt: new Date('2026-02-15T00:00:00Z'),
                CommunicationSuppressionListID: null,
            },
        ],
        'MJ: Lists': COMMS_V2_WORLD.lists.map((l) => ({ ...l })),
        'MJ: List Details': [
            // Q4 Launch Audience (alice, bob, dave)
            { ID: 'ld-q4-1', ListID: COMMS_V2_WORLD.lists[0].ID, RecordID: 'contact-alice', Status: 'Active', Sequence: 1 },
            { ID: 'ld-q4-2', ListID: COMMS_V2_WORLD.lists[0].ID, RecordID: 'contact-bob', Status: 'Active', Sequence: 2 },
            { ID: 'ld-q4-3', ListID: COMMS_V2_WORLD.lists[0].ID, RecordID: 'contact-dave', Status: 'Active', Sequence: 3 },
            // Split Test Holdout Cell (dave)
            { ID: 'ld-holdout-1', ListID: COMMS_V2_WORLD.lists[1].ID, RecordID: 'contact-dave', Status: 'Active', Sequence: 1 },
            // Compliance DNE List (eve)
            { ID: 'ld-dne-1', ListID: COMMS_V2_WORLD.lists[2].ID, RecordID: 'contact-eve', Status: 'Active', Sequence: 1 },
        ],
        'MJ: Communication Suppression Lists': COMMS_V2_WORLD.suppressionLists.map((s) => ({ ...s })),
        'MJ: Communication Runs': [
            { ID: 'run-deferred-1', Status: 'Pending', Direction: 'Sending', UserID: COMMS_V2_WORLD.users[0].ID },
        ],
        'MJ: Communication Logs': [
            {
                ID: 'log-deferred-due-1',
                CommunicationRunID: 'run-deferred-1',
                CommunicationEndpointID: 'ep-contact-bob',
                CommunicationProviderID: COMMS_V2_WORLD.providers[0].ID,
                CommunicationProviderMessageTypeID: COMMS_V2_WORLD.providerMessageTypes[0].ID,
                CommunicationSenderID: COMMS_V2_WORLD.senders[0].ID,
                RecipientAddress: 'bob.vance@example.org',
                Direction: 'Sending',
                Status: 'Pending',
                MessageClass: 'Operational',
                ScheduledAt: fixedSchedule,
                DeferredPayload: JSON.stringify({ Subject: 'Deferred Due', Body: 'Hello deferred', HTMLBody: '<p>Hello</p>' }),
                MessageDate: new Date('2026-09-10T10:00:00Z'),
            },
        ],
        'MJ: Communication Consent Audit Logs': [],
        'MJ: Communication Run Chunks': [],
        'MJ: Communication Endpoint Principals': [],
        'MJ: Communication Compliance Regimes': [],
        'MJ: Communication Compliance Rule Types': [],
        'MJ: Communication Compliance Regime Rules': [],
        'MJ: Communication Compliance Regime Jurisdictions': [],
        'MJ: Communication Suppression Policies': [],
        'MJ: Communication Sending Domains': [],
        'MJ: Communication Sender Types': [],
        'MJ: Entity Communication Message Types': [],
        'MJ: Entity Communication Fields': [],
        'MJ: Jurisdictions': [],
        'MJ: Jurisdiction Members': [],
    };

    const executedSqlQueries = [];

    const makeEntityProxy = (entityName, row) => {
        const state = { ...row };
        const entity = {
            NewRecord() {
                state.ID = randomUUID();
            },
            async Load(id) {
                const list = tables[entityName] ?? [];
                const found = list.find((r) => String(r.ID).toLowerCase() === String(id).toLowerCase());
                if (!found) return false;
                Object.assign(state, found);
                return true;
            },
            async InnerLoad(compositeKey) {
                const kv = compositeKey?.KeyValuePairs?.[0];
                if (!kv) return false;
                const list = tables[entityName] ?? [];
                const found = list.find((r) => String(r[kv.FieldName]).toLowerCase() === String(kv.Value).toLowerCase());
                if (!found) return false;
                Object.assign(state, found);
                return true;
            },
            async Save() {
                const list = (tables[entityName] ??= []);
                if (!state.ID) state.ID = randomUUID();
                const idx = list.findIndex((r) => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                if (idx >= 0) list[idx] = { ...state };
                else list.push({ ...state });
                return true;
            },
            LatestResult: { CompleteMessage: '' },
        };
        return new Proxy(entity, {
            get(target, prop) {
                if (prop in target) return target[prop];
                if (prop === 'AgentMetadataJSONObject') {
                    return typeof state.AgentMetadataJSON === 'string' ? JSON.parse(state.AgentMetadataJSON) : null;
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
        PlatformKey: platformKey,
        ProviderType: 'Database',
        InstanceConnectionString: `comms-v2-memory-${platformKey}-${randomUUID()}`,
        CurrentUser: callerUser,
        MJCoreSchemaName: '__mj',
        Entities: [
            contactsEntity,
            ...Object.keys(tables)
                .filter((name) => name !== 'Contacts')
                .map((name, idx) => makeEntityInfo(`90000000-0000-4000-8000-${String(idx).padStart(12, '0')}`, name)),
        ],
        Authorizations: [{ ID: 'auth-tx', Name: 'Communications: Send Transactional', IsActive: true }],
        AuthorizationRoles: [{ ID: 'ar-1', AuthorizationID: 'auth-tx', RoleID: COMMS_V2_WORLD.roles[0].ID, Type: 'Allow' }],
        EntityByName(name) {
            return this.Entities.find((e) => e.Name.toLowerCase() === name?.toLowerCase());
        },
        EntityByID(id) {
            return this.Entities.find((e) => String(e.ID).toLowerCase() === String(id).toLowerCase());
        },
        async GetEntityObject(entityName) {
            return makeEntityProxy(entityName, {}, true);
        },
        async MarkListDetailDisabled(listId, recordId) {
            const target = tables['MJ: List Details'].find((d) => d.ListID === listId && d.RecordID === recordId);
            if (target) target.Status = 'Disabled';
        },
        async ExecuteSQL(sql, parameters, options) {
            executedSqlQueries.push({ sql, params: parameters ?? [], description: options?.description });
            if (options?.description === 'CommunicationSendService.claimDueDeferredLogs') {
                const cutoff = parameters[1] instanceof Date ? parameters[1] : new Date();
                const due = tables['MJ: Communication Logs'].filter(
                    (l) => l.Status === 'Pending' && l.Direction === 'Sending' && l.ScheduledAt instanceof Date && l.ScheduledAt <= cutoff,
                );
                for (const l of due) l.Status = 'In-Progress';
                return due.map((l) => ({ ID: l.ID }));
            }
            return [];
        },
        _calls: 0,
        async RunView(params) {
            this._calls++;
            const all = [...(tables[params.EntityName] ?? [])];
            const filter = String(params.ExtraFilter ?? '');
            let filtered = all;
            const idEq = /(?:^|[\s(])\[?ID\]?\s*=\s*'([^']+)'/i.exec(filter);
            if (idEq) filtered = filtered.filter((r) => String(r.ID).toLowerCase() === idEq[1].toLowerCase());
            const idIn = /(?:^|[\s(])\[?ID\]?\s+IN\s*\(([^)]+)\)/i.exec(filter);
            if (idIn) {
                const ids = new Set(Array.from(idIn[1].matchAll(/'([^']+)'/g)).map((m) => m[1].toLowerCase()));
                filtered = filtered.filter((r) => ids.has(String(r.ID).toLowerCase()));
            }
            const vhEq = /ValueHash\s*=\s*'([^']+)'/i.exec(filter);
            if (vhEq) filtered = filtered.filter((r) => String(r.ValueHash).toLowerCase() === vhEq[1].toLowerCase());
            const vhIn = /ValueHash\s+IN\s*\(([^)]+)\)/i.exec(filter);
            if (vhIn) {
                const vhs = new Set(Array.from(vhIn[1].matchAll(/'([^']+)'/g)).map((m) => m[1].toLowerCase()));
                filtered = filtered.filter((r) => vhs.has(String(r.ValueHash).toLowerCase()));
            }
            const bmEq = /BaseMessageTypeID\s*=\s*'([^']+)'/i.exec(filter);
            if (bmEq) filtered = filtered.filter((r) => String(r.BaseMessageTypeID).toLowerCase() === bmEq[1].toLowerCase());
            const csEq = /CommunicationSenderID\s*=\s*'([^']+)'/i.exec(filter);
            if (csEq) filtered = filtered.filter((r) => String(r.CommunicationSenderID).toLowerCase() === csEq[1].toLowerCase());
            const epIn = /CommunicationEndpointID\s+IN\s*\(([^)]+)\)/i.exec(filter);
            if (epIn && params.EntityName === 'MJ: Communication Suppressions') {
                const epIds = new Set(Array.from(epIn[1].matchAll(/'([^']+)'/g)).map((m) => m[1].toLowerCase()));
                const recMatch = /RecordID\s+IN\s*\(([^)]+)\)/i.exec(filter);
                const recIds = recMatch ? new Set(Array.from(recMatch[1].matchAll(/'([^']+)'/g)).map((m) => m[1])) : new Set();
                filtered = filtered.filter(
                    (r) =>
                        r.Status === 'Active' &&
                        ((r.CommunicationEndpointID && epIds.has(String(r.CommunicationEndpointID).toLowerCase())) ||
                            (r.RecordID && recIds.has(String(r.RecordID)))),
                );
            }
            const listIdMatch = /(?:^|[\s(])\[?ListID\]?\s*=\s*'([^']+)'/i.exec(filter);
            if (listIdMatch) filtered = filtered.filter((r) => String(r.ListID).toLowerCase() === listIdMatch[1].toLowerCase());
            if (/(?:^|[\s(])\[?Status\]?\s*=\s*'Active'/i.test(filter)) {
                filtered = filtered.filter((r) => r.Status === 'Active');
            }
            const suppListMatch = /(?:^|[\s(])\[?CommunicationSuppressionListID\]?\s*=\s*'([^']+)'/i.exec(filter);
            if (suppListMatch) {
                filtered = filtered.filter(
                    (r) =>
                        r.Status === 'Active' &&
                        String(r.CommunicationSuppressionListID ?? '').toLowerCase() === suppListMatch[1].toLowerCase(),
                );
            }
            const recEq = /(?:^|[\s(])\[?RecordID\]?\s*=\s*'([^']+)'/i.exec(filter);
            if (recEq) filtered = filtered.filter((r) => r.RecordID === recEq[1]);
            const prefEq = /(?:^|[\s(])\[?CommunicationPreferenceID\]?\s*=\s*'([^']+)'/i.exec(filter);
            if (prefEq) {
                filtered = filtered.filter((r) => String(r.CommunicationPreferenceID).toLowerCase() === prefEq[1].toLowerCase());
            }

            const results =
                params.ResultType === 'entity_object' ? filtered.map((r) => makeEntityProxy(params.EntityName, r)) : filtered;
            return { Success: true, Results: results, TotalRowCount: results.length };
        },
        async RunViews(paramsList, user) {
            return Promise.all(paramsList.map((p) => provider.RunView(p, user)));
        },
    };

    const delivered = [];
    const sendFn = async (msg) => {
        delivered.push(msg);
        const res = new MessageResult();
        res.Message = msg;
        res.Success = true;
        res.Error = '';
        res.ProviderMessageID = `pm-int-${delivered.length}`;
        return res;
    };
    activeSendHandler = sendFn;
    const fakeSendProvider = {
        Delivered: delivered,
        AsProvider: () => ({
            SendSingleMessage: sendFn,
        }),
    };

    return { provider, callerUser, fakeSendProvider, executedSqlQueries };
}

describe('Comms V2 & ConsentBridge Dual-DBMS Cross-Stack Integration (REQ-2.2.6)', () => {
    for (const platform of ['sqlserver', 'postgresql']) {
        it(`verifies end-to-end Comms V2 workflows & ConsentBridge loop prevention on ${platform}`, async () => {
            assert.ok(countSeededCommsV2WorldRecords() >= 20);
            const { provider, callerUser, fakeSendProvider, executedSqlQueries } = createDualDbmsCommsWorldProvider(platform);

            const engineBase = CommunicationEngineBase.Instance;
            engineBase._provider = undefined;
            engineBase._loaded = false;
            SetProvider(provider);

            await CommunicationEngineBase.Instance.Config(true, callerUser, provider);
            await CommunicationEngine.Instance.Config(true, callerUser, provider);
            if (CommunicationEngine.Instance.Providers.length === 0) {
                throw new Error(`Providers empty! base.Loaded=${CommunicationEngineBase.Instance.Loaded}, calls=${provider._calls}, providerEq=${CommunicationEngineBase.Instance.ProviderToUse === provider}, entitiesCount=${provider.Entities.length}, provPermLen=${provider.EntityByName('MJ: Communication Providers')?.Permissions?.length}, denied=${JSON.stringify(CommunicationEngineBase.Instance._deniedEntityNames)}`);
            }

            const report = await runCommsV2CrossStackCheck(provider, fakeSendProvider, executedSqlQueries);
            assert.equal(report.passed, true);
            assert.equal(report.platform, platform);
            assert.equal(report.assertionsPassed, 7);
        });
    }
});
