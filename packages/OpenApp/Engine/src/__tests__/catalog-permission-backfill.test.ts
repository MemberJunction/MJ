/**
 * The catalog permission backfill gives newly added System-owned agents and skills an Everyone
 * grant. Its snapshot is what keeps a record an administrator locked down from being opened up
 * again, so a snapshot or a read that is incomplete must stop the backfill, and a grant that fails
 * to save must be reported rather than dropped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunView, SYSTEM_USER_ID, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { UUIDSet } from '@memberjunction/global';
import {
    BackfillNewlyAddedCatalogAgentAndSkillPermissions,
    SnapshotExistingCatalogAgentsAndSkills,
    TryBackfillNewlyAddedCatalogAgentAndSkillPermissions,
    TrySnapshotExistingCatalogAgentsAndSkills,
    type CatalogAgentAndSkillSnapshot,
} from '../install/catalog-permission-backfill.js';

const LOCKED_AGENT = 'd1000000-0000-4000-8000-000000000001';
const NEW_AGENT = 'd1000000-0000-4000-8000-000000000002';
const NEW_AGENT_WITH_GRANT = 'd1000000-0000-4000-8000-000000000003';
const NEW_SKILL = 'd2000000-0000-4000-8000-000000000001';

const systemUser = new UserInfo(undefined, { ID: SYSTEM_USER_ID, Name: 'System', Type: 'Owner', UserRoles: [] });
const developer = new UserInfo(undefined, { ID: 'd3000000-0000-4000-8000-000000000001', Name: 'Dev', Type: 'User', UserRoles: [] });

type ReadResult = { Success: boolean; Results: unknown[]; ErrorMessage?: string };

/** What the stubbed catalog reads return, by entity name; a missing entry is a failed read. */
let tables: Record<string, unknown[] | undefined>;
let readUsers: Array<UserInfo | undefined>;

class GrantStandIn {
    public static Saves: Array<Record<string, unknown>> = [];
    public static Refuse = false;
    public Values: Record<string, unknown> = {};
    public LatestResult = { CompleteMessage: 'the grant was refused by validation' };
    public NewRecord(): boolean {
        return true;
    }
    public async Save(): Promise<boolean> {
        if (GrantStandIn.Refuse) return false;
        GrantStandIn.Saves.push(this.Values);
        return true;
    }
}

const provider = {
    GetEntityObject: vi.fn(async () =>
        new Proxy(new GrantStandIn(), {
            set(target, prop, value) {
                if (prop in target) Reflect.set(target, prop, value);
                else target.Values[String(prop)] = value;
                return true;
            },
        }),
    ),
} as unknown as IMetadataProvider;

function answer(entityName: string): ReadResult {
    const rows = tables[entityName];
    return rows ? { Success: true, Results: rows } : { Success: false, Results: [], ErrorMessage: 'read refused' };
}

beforeEach(() => {
    readUsers = [];
    GrantStandIn.Saves = [];
    GrantStandIn.Refuse = false;
    tables = {
        'MJ: AI Agents': [
            { ID: LOCKED_AGENT, Name: 'Query Builder', BaseAgentID: null, OwnerUserID: null },
            { ID: NEW_AGENT, Name: 'New Agent', BaseAgentID: null, OwnerUserID: SYSTEM_USER_ID },
            { ID: NEW_AGENT_WITH_GRANT, Name: 'Granted Agent', BaseAgentID: null, OwnerUserID: null },
        ],
        'MJ: AI Agent Permissions': [{ AgentID: NEW_AGENT_WITH_GRANT }],
        'MJ: AI Skills': [{ ID: NEW_SKILL, Name: 'New Skill', CreatedByUserID: null }],
        'MJ: AI Skill Permissions': [],
    };
    vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunViews: async (params: Array<{ EntityName: string }>, user?: UserInfo) => {
            readUsers.push(user);
            return params.map((p) => answer(p.EntityName));
        },
    } as unknown as RunView);
});

afterEach(() => {
    vi.restoreAllMocks();
});

/** A snapshot taken when only the locked-down agent existed. */
function snapshotBefore(): CatalogAgentAndSkillSnapshot {
    return { ExistingAgentIDs: new UUIDSet([LOCKED_AGENT]), ExistingSkillIDs: new UUIDSet() };
}

describe('SnapshotExistingCatalogAgentsAndSkills', () => {
    it('returns null when the agents cannot be read', async () => {
        tables['MJ: AI Agents'] = undefined;

        expect(await SnapshotExistingCatalogAgentsAndSkills(provider, systemUser)).toBeNull();
    });

    it('returns null when the skills cannot be read', async () => {
        tables['MJ: AI Skills'] = undefined;

        expect(await SnapshotExistingCatalogAgentsAndSkills(provider, systemUser)).toBeNull();
    });

    it('returns null when there is no system user, rather than reading as another user', async () => {
        vi.mocked(WellKnownUserSource.Instance.GetSystemUser).mockResolvedValue(null);

        expect(await SnapshotExistingCatalogAgentsAndSkills(provider, developer)).toBeNull();
        expect(readUsers).toEqual([]);
    });

    it('reads as the system user even when another user is passed', async () => {
        const snapshot = await SnapshotExistingCatalogAgentsAndSkills(provider, developer);

        expect(snapshot?.ExistingAgentIDs.Has(LOCKED_AGENT)).toBe(true);
        expect(readUsers).toEqual([systemUser]);
    });
});

describe('BackfillNewlyAddedCatalogAgentAndSkillPermissions', () => {
    it('grants Everyone only on new System-owned records without permission rows', async () => {
        const result = await BackfillNewlyAddedCatalogAgentAndSkillPermissions(provider, snapshotBefore(), systemUser, () => undefined);

        expect(result.BackfilledAgents.map((a) => a.ID)).toEqual([NEW_AGENT]);
        expect(result.BackfilledSkills.map((s) => s.ID)).toEqual([NEW_SKILL]);
        expect(GrantStandIn.Saves.map((v) => v.AgentID ?? v.SkillID)).toEqual([NEW_AGENT, NEW_SKILL]);
        expect(GrantStandIn.Saves.every((v) => v.Type === 'Everyone')).toBe(true);
    });

    it('leaves new agents and skills owned by a user without a grant', async () => {
        const userAgent = 'd1000000-0000-4000-8000-000000000004';
        const userSkill = 'd2000000-0000-4000-8000-000000000002';
        tables['MJ: AI Agents'] = [{ ID: userAgent, Name: 'My Agent', BaseAgentID: null, OwnerUserID: developer.ID }];
        tables['MJ: AI Skills'] = [{ ID: userSkill, Name: 'My Skill', CreatedByUserID: developer.ID }];

        const result = await BackfillNewlyAddedCatalogAgentAndSkillPermissions(provider, snapshotBefore(), systemUser, () => undefined);

        expect(result.BackfilledAgents).toEqual([]);
        expect(result.BackfilledSkills).toEqual([]);
        expect(GrantStandIn.Saves).toEqual([]);
    });

    it('skips with a warning, granting nothing, when there is no snapshot', async () => {
        const warned: string[] = [];

        const result = await BackfillNewlyAddedCatalogAgentAndSkillPermissions(provider, null, systemUser, (m) => warned.push(m));

        expect(result.SkippedReason).toBeDefined();
        expect(warned).toHaveLength(1);
        expect(GrantStandIn.Saves).toEqual([]);
    });

    it('skips, granting nothing, when the permission rows cannot be read', async () => {
        tables['MJ: AI Agent Permissions'] = undefined;

        const result = await BackfillNewlyAddedCatalogAgentAndSkillPermissions(provider, snapshotBefore(), systemUser, () => undefined);

        expect(result.SkippedReason).toBeDefined();
        expect(GrantStandIn.Saves).toEqual([]);
    });

    it('skips, granting nothing, when there is no system user', async () => {
        vi.mocked(WellKnownUserSource.Instance.GetSystemUser).mockResolvedValue(null);

        const result = await BackfillNewlyAddedCatalogAgentAndSkillPermissions(provider, snapshotBefore(), developer, () => undefined);

        expect(result.SkippedReason).toBeDefined();
        expect(GrantStandIn.Saves).toEqual([]);
    });

    it('reports a grant that fails to save', async () => {
        GrantStandIn.Refuse = true;
        const warned: string[] = [];

        const result = await BackfillNewlyAddedCatalogAgentAndSkillPermissions(provider, snapshotBefore(), systemUser, (m) => warned.push(m));

        expect(result.BackfilledAgents).toEqual([]);
        expect(result.Failures.map((f) => f.ID)).toEqual([NEW_AGENT, NEW_SKILL]);
        expect(result.Failures[0].Message).toBe('the grant was refused by validation');
        expect(warned.filter((m) => m.startsWith('Could not add an Everyone grant'))).toHaveLength(2);
    });
});

describe('the install-path wrappers', () => {
    it('turn a thrown read into a null snapshot and a warning', async () => {
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunViews: async () => {
                throw new Error('connection reset');
            },
        } as unknown as RunView);
        const warned: string[] = [];

        expect(await TrySnapshotExistingCatalogAgentsAndSkills(provider, systemUser, (m) => warned.push(m))).toBeNull();
        expect(warned[0]).toContain('connection reset');
    });

    it('turn a thrown backfill into a returned warning', async () => {
        vi.mocked(RunView.FromMetadataProvider).mockReturnValue({
            RunViews: async () => {
                throw new Error('connection reset');
            },
        } as unknown as RunView);

        const warnings = await TryBackfillNewlyAddedCatalogAgentAndSkillPermissions(provider, snapshotBefore(), systemUser, () => undefined);

        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('connection reset');
    });
});
