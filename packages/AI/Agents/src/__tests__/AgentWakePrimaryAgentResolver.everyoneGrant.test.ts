/**
 * `ResolvePrimaryUserAgentForWakeTarget` reads agent permission rows from the database when the
 * AI engine cache does not know the target. Those rows come back as `simple` results holding only
 * the columns the resolver asks for, so an `Everyone` grant is honoured only if `Type` is among
 * them. The fake provider below projects every result onto the requested `Fields`, as the real
 * providers do.
 */
import { describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';

// An engine that knows nothing, so resolution falls through to the database path.
vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        get Instance() {
            return {};
        },
    },
}));

import { ResolvePrimaryUserAgentForWakeTarget } from '../AgentWakePrimaryAgentResolver';

const ROOT_ID = '9a000000-0000-4000-8000-000000000001';
const REQUIRED_TEMPLATE_ID = '9a000000-0000-4000-8000-000000000002';
const TEMPLATE_OWNER_ID = '9b000000-0000-4000-8000-000000000001';
const CAROL_ID = '9b000000-0000-4000-8000-000000000002';

type Row = Record<string, unknown>;

const AGENT_ROWS: Row[] = [
    { ID: ROOT_ID, Name: 'Core Assistant', BaseAgentID: null, RootBaseAgentID: null, OwnerUserID: null, IsPrimaryInstance: false, InstantiationMode: 'Optional' },
    { ID: REQUIRED_TEMPLATE_ID, Name: 'Org Assistant', BaseAgentID: ROOT_ID, RootBaseAgentID: ROOT_ID, OwnerUserID: TEMPLATE_OWNER_ID, IsPrimaryInstance: false, InstantiationMode: 'Required' },
];

/** Full stored rows: both agents are shared with Everyone for view and run. */
const PERMISSION_ROWS: Row[] = [ROOT_ID, REQUIRED_TEMPLATE_ID].map((agentId, i) => ({
    ID: `9c000000-0000-4000-8000-00000000000${i + 1}`,
    AgentID: agentId,
    Type: 'Everyone',
    UserID: null,
    RoleID: null,
    CanView: true,
    CanRun: true,
    CanEdit: false,
    CanDelete: false,
    CanInstantiate: true,
    Comments: null,
}));

function project(rows: Row[], fields: string[] | undefined): Row[] {
    if (!fields) return rows;
    return rows.map((row) => Object.fromEntries(fields.filter((f) => f in row).map((f) => [f, row[f]])));
}

function agentRowsFor(filter: string): Row[] {
    if (filter.includes(`OwnerUserID='${CAROL_ID}'`)) return [];
    return AGENT_ROWS.filter((row) => filter.includes(String(row.ID)));
}

function makeProvider(): IMetadataProvider {
    const runView = vi.fn(async (params: { EntityName?: string; ExtraFilter?: string; Fields?: string[] }) => {
        const filter = params.ExtraFilter ?? '';
        switch (params.EntityName) {
            case 'MJ: AI Agent Permissions':
                return { Success: true, Results: project(PERMISSION_ROWS, params.Fields) };
            case 'MJ: AI Agents':
                return { Success: true, Results: project(agentRowsFor(filter), params.Fields) };
            default:
                return { Success: true, Results: [] };
        }
    });
    return { RunView: runView } as unknown as IMetadataProvider;
}

describe('ResolvePrimaryUserAgentForWakeTarget — database path with an Everyone grant', () => {
    it('lets a user with no roles reach a Required template that Everyone may run', async () => {
        const carol = new UserInfo(undefined, { ID: CAROL_ID, Name: 'Carol', Email: 'carol@example.com', Type: 'User', UserRoles: [] });

        const result = await ResolvePrimaryUserAgentForWakeTarget(REQUIRED_TEMPLATE_ID, CAROL_ID, carol, makeProvider());

        expect(result.ID).toBe(REQUIRED_TEMPLATE_ID);
        expect(result.PermissionDenied).toBeUndefined();
        expect(result.OnboardingRequired).toBe(true);
        expect(result.OnboardingRequiredMessage).toBe("User has not onboarded required template 'Org Assistant'");
    });
});
