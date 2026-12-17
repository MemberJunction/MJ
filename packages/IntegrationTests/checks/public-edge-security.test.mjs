import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PUBLIC_EDGE_WORLD } from '../world/public-edge-world.mjs';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { SetProvider, UserInfo } from '../../MJCore/dist/index.js';

// Ensure @memberjunction/server config bootstrap does not abort when running offline world tests without DB env vars
process.env.DB_DATABASE ??= 'mj_public_edge_world_test';
process.env.DB_USERNAME ??= 'sa';
process.env.DB_PASSWORD ??= 'TestWorldPassword123!';

const { runPublicEdgeSecurityCheck } = await import('./public-edge-security.check.mjs');

function createPublicEdgeWorldProvider() {
    const tables = {
        'MJ: Public Endpoints': PUBLIC_EDGE_WORLD.publicEndpoints.map((r) => ({ ...r })),
        'MJ: Magic Link Invites': [],
        'MJ: Magic Link Invite Allowed Domains': [],
        'MJ: Magic Link Redemptions': [],
        'MJ: Resource Types': PUBLIC_EDGE_WORLD.resourceTypes.map((r) => ({ ...r })),
        'MJ: Application Roles': [],
    };

    const makeEntityProxy = (entityName, row) => {
        const state = { ...row };
        const entity = {
            LatestResult: { CompleteMessage: '' },
            NewRecord() {
                state.ID = randomUUID();
            },
            async Load(id) {
                const found = (tables[entityName] ?? []).find((r) => String(r.ID).toLowerCase() === String(id).toLowerCase());
                if (!found) return false;
                Object.assign(state, found);
                return true;
            },
            async Save() {
                if (!state.ID) state.ID = randomUUID();
                const list = tables[entityName] ?? [];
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

    return {
        PlatformKey: 'mssql',
        MJCoreSchemaName: '__mj',
        Roles: PUBLIC_EDGE_WORLD.roles,
        Applications: PUBLIC_EDGE_WORLD.applications,
        Dialect: {
            ProcedureCallSyntax: (_schema, name) => `EXEC ${name}`,
        },
        BuildParameterPlaceholder: (idx) => `@p${idx}`,
        async ExecuteSQL(_sql, params) {
            const inviteId = String(params?.[0] ?? '');
            const invite = tables['MJ: Magic Link Invites'].find((i) => String(i.ID) === inviteId);
            if (!invite || invite.Status !== 'Active' || invite.UseCount >= invite.MaxUses || new Date(invite.ExpiresAt).getTime() <= Date.now()) {
                return [];
            }
            invite.UseCount += 1;
            invite.ConsumedAt = new Date();
            if (invite.UseCount >= invite.MaxUses) {
                invite.Status = 'Consumed';
            }
            return [{ ID: invite.ID }];
        },
        async GetEntityObject(entityName) {
            return makeEntityProxy(entityName, { Status: 'Active', UseCount: 0, MaxUses: 1 });
        },
        async RunView(params) {
            const rows = tables[params.EntityName] ?? [];
            const filter = params.ExtraFilter ?? '';
            const matched = rows.filter((row) => {
                if (params.EntityName === 'MJ: Public Endpoints') {
                    const keyMatch = filter.match(/PublicKey\s*=\s*'([^']+)'/);
                    if (keyMatch) return row.PublicKey === keyMatch[1];
                }
                if (params.EntityName === 'MJ: Magic Link Invites') {
                    const hashMatch = filter.match(/TokenHash\s*=\s*'([^']+)'/);
                    if (hashMatch) return row.TokenHash === hashMatch[1];
                    const idMatch = filter.match(/ID\s*=\s*'([^']+)'/);
                    if (idMatch) return row.ID === idMatch[1];
                }
                if (params.EntityName === 'MJ: Magic Link Invite Allowed Domains') {
                    const idMatch = filter.match(/InviteID\s*=\s*'([^']+)'/);
                    if (idMatch) return row.InviteID === idMatch[1];
                }
                if (params.EntityName === 'MJ: Resource Types') {
                    const idMatch = filter.match(/ID\s*=\s*'([^']+)'/);
                    if (idMatch) return row.ID === idMatch[1];
                }
                return true;
            });
            return {
                Success: true,
                Results: params.ResultType === 'entity_object' ? matched.map((r) => makeEntityProxy(params.EntityName, r)) : matched,
            };
        },
    };
}

describe('Adversarial Public-Edge & MagicLink Phase 6 Integration Check', () => {
    beforeEach(() => {
        if (UserCache.Instance) {
            UserCache.Instance.Users.splice(
                0,
                UserCache.Instance.Users.length,
                ...PUBLIC_EDGE_WORLD.users.map((u) => new UserInfo(null, u)),
            );
        }
    });

    it('passes all cross-stack adversarial security checks against the seeded public-edge world', async () => {
        const provider = createPublicEdgeWorldProvider();
        SetProvider(provider);
        const result = await runPublicEdgeSecurityCheck(provider);
        assert.equal(result.passed, true);
        assert.ok(result.assertionsPassed >= 7);
        assert.deepEqual(result.assertions, [
            'global-dto-policy-normalization',
            'fail-closed-cors-and-frame-ancestors-none',
            'turnstile-hostname-spoofing-rejected-with-remoteip',
            'honeypot-replay-rejected',
            'redis-lua-rate-limit-429-enforced',
            'redis-outage-falls-back-to-in-memory-without-dropping-enforcement',
            'scoped-public-session-anonymous-only',
            'magic-link-anonymous-embed-domain-and-lifecycle',
        ]);
    });
});
