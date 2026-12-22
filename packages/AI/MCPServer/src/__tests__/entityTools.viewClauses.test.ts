/**
 * The MCP Run View tool screens the caller's filter and sort as the GraphQL and REST view routes
 * do: a clause the screen refuses never reaches RunView, and a plain one passes through unchanged.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, RunViewParams, UserInfo } from '@memberjunction/core';
import type { MCPSessionContext, ToolConfig } from '../Server.js';

const ENTITY_ID = 'B0000000-0000-4000-8000-000000000004';
const ENTITY_NAME = 'Screened Notes';

const { state } = vi.hoisted(() => ({
    state: { entity: null as EntityInfo | null, runViewParams: [] as RunViewParams[] },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        Metadata: class {
            get Entities() {
                return state.entity ? [state.entity] : [];
            }
        },
        RunView: class {
            async RunView(params: RunViewParams) {
                state.runViewParams.push(params);
                return { Success: true, Results: [{ ID: 'n1', Body: 'open' }], ErrorMessage: '' };
            }
        },
    };
});

vi.mock('@memberjunction/server', () => ({}));

import { addEntityRunViewTool as AddEntityRunViewTool } from '../Server.js';

function notesEntity(): EntityInfo {
    return new EntityInfo({
        ID: ENTITY_ID, Name: ENTITY_NAME, ClassName: 'ScreenedNotes', SchemaName: 'dbo', BaseTable: 'Note', BaseView: 'vwScreenedNotes',
        IncludeInAPI: true,
        Fields: [
            { ID: 'n-id', EntityID: ENTITY_ID, Sequence: 1, Name: 'ID', Entity: ENTITY_NAME, Type: 'nvarchar', IsPrimaryKey: true },
            { ID: 'n-body', EntityID: ENTITY_ID, Sequence: 2, Name: 'Body', Entity: ENTITY_NAME, Type: 'nvarchar', AllowsNull: true },
        ],
    });
}

const caller = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', Email: 'c@example.com', IsActive: true });
const session: MCPSessionContext = { user: caller, authMethod: 'apiKey' };

async function runView(props: Record<string, unknown>): Promise<{ Success: boolean; Results: unknown[]; ErrorMessage?: string }> {
    let tool: ToolConfig | null = null;
    AddEntityRunViewTool((c) => { tool = c; }, state.entity as EntityInfo);
    if (!tool) throw new Error('tool was not registered');
    return JSON.parse(await (tool as ToolConfig).execute(props, session));
}

describe('MCP Run View tool: caller filter and sort are screened like the GraphQL and REST view routes', () => {
    beforeEach(() => {
        state.entity = notesEntity();
        state.runViewParams = [];
    });

    it('refuses a filter the screen refuses and does not run the view', async () => {
        const out = await runView({ extraFilter: 'ID IN (SELECT ID FROM dbo.Unlisted)' });

        expect(out.Success).toBe(false);
        expect(out.Results).toEqual([]);
        expect(out.ErrorMessage).toMatch(/Invalid ExtraFilter/);
        expect(state.runViewParams).toHaveLength(0);
    });

    it('refuses a sort the screen refuses and does not run the view', async () => {
        const out = await runView({ orderBy: '(SELECT TOP 1 Body FROM dbo.Unlisted)' });

        expect(out.Success).toBe(false);
        expect(out.ErrorMessage).toMatch(/Invalid OrderBy/);
        expect(state.runViewParams).toHaveLength(0);
    });

    it('passes a plain filter and sort through to the view unchanged', async () => {
        const out = await runView({ extraFilter: "Body = 'open'", orderBy: 'Body DESC' });

        expect(out.Success).toBe(true);
        expect(state.runViewParams).toHaveLength(1);
        expect(state.runViewParams[0].ExtraFilter).toBe("Body = 'open'");
        expect(state.runViewParams[0].OrderBy).toBe('Body DESC');
    });

    it('refuses a filter or sort on the change history columns of MJ: Record Changes', async () => {
        state.entity = new EntityInfo({ ID: 'B0000000-0000-4000-8000-000000000006', Name: 'MJ: Record Changes', ClassName: 'MJRecordChanges', SchemaName: '__mj', BaseTable: 'RecordChange', BaseView: 'vwRecordChanges', IncludeInAPI: true });

        const filtered = await runView({ extraFilter: "ChangesJSON LIKE '%a%'" });
        const sorted = await runView({ orderBy: 'FullRecordJSON' });

        expect(filtered.Success).toBe(false);
        expect(filtered.ErrorMessage).toMatch(/Invalid ExtraFilter: .* cannot be used in a filter or sort on entity 'MJ: Record Changes'/);
        expect(sorted.Success).toBe(false);
        expect(sorted.ErrorMessage).toMatch(/Invalid OrderBy: .* cannot be used in a filter or sort on entity 'MJ: Record Changes'/);
        expect(state.runViewParams).toHaveLength(0);
    });

    it('runs the view when no filter or sort is given', async () => {
        const out = await runView({});

        expect(out.Success).toBe(true);
        expect(state.runViewParams[0].ExtraFilter).toBeUndefined();
        expect(state.runViewParams[0].OrderBy).toBeUndefined();
    });
});
