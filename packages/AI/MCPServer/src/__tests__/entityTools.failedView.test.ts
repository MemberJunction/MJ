/**
 * The MCP Run View tool answers a failed view query with a fixed message; the provider's own
 * message is written to the server log.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, FieldSecurityError, MarkClientSafeRefusal, UserInfo, type RunViewResult } from '@memberjunction/core';
import type { MCPSessionContext, ToolConfig } from '../Server.js';

const PROVIDER_DETAIL = 'provider detail 7f3a';

const { state, logError } = vi.hoisted(() => ({
    state: { entity: null as EntityInfo | null, mode: 'returned' as 'returned' | 'thrown' },
    logError: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: logError,
        Metadata: class {
            get Entities() {
                return state.entity ? [state.entity] : [];
            }
        },
        RunView: class {
            async RunView() {
                if (state.mode === 'thrown') throw new Error(PROVIDER_DETAIL);
                return { Success: false, Results: [{ detail: PROVIDER_DETAIL }], RenderedSQL: PROVIDER_DETAIL, RowCount: 0, TotalRowCount: 0, ErrorMessage: PROVIDER_DETAIL };
            }
        },
    };
});

vi.mock('@memberjunction/server', () => ({}));

import { AddEntityRunViewTool } from '../tools/entityTools.js';
import { RunViewForClient, VIEW_QUERY_FAILED_MESSAGE } from '../tools/viewQueryFailure.js';

const ENTITY_ID = 'B0000000-0000-4000-8000-000000000003';

function itemsEntity(): EntityInfo {
    return new EntityInfo({
        ID: ENTITY_ID, Name: 'Items', ClassName: 'Items', SchemaName: 'dbo', BaseTable: 'Item', BaseView: 'vwItems',
        IncludeInAPI: true,
        Fields: [{ ID: 'i-id', EntityID: ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'Items', Type: 'nvarchar', IsPrimaryKey: true }],
    });
}

function runViewTool(): ToolConfig {
    let captured: ToolConfig | null = null;
    AddEntityRunViewTool((c) => { captured = c; }, state.entity as EntityInfo);
    if (!captured) throw new Error('tool was not registered');
    return captured;
}

const caller = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', Name: 'Caller', Email: 'c@example.com', IsActive: true });
const session: MCPSessionContext = { user: caller, authMethod: 'apiKey' };

describe.each(['returned', 'thrown'] as const)('MCP Run View tool — failed view query (%s by the provider)', (mode) => {
    beforeEach(() => {
        state.entity = itemsEntity();
        state.mode = mode;
        logError.mockClear();
    });

    it('returns the fixed message and logs the provider message', async () => {
        const text = await runViewTool().execute({}, session);
        const out = JSON.parse(text) as { Success: boolean; ErrorMessage: string };

        expect(out.Success).toBe(false);
        expect(out.ErrorMessage).toBe(VIEW_QUERY_FAILED_MESSAGE);
        expect(text).not.toContain(PROVIDER_DETAIL);
        expect(logError.mock.calls.some((call) => String(call[0]).includes(PROVIDER_DETAIL))).toBe(true);
    });
});

describe('RunViewForClient — refusals written for the client keep their message', () => {
    const failed = (message: string): RunViewResult => ({ Success: false, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, UserViewRunID: '', ErrorMessage: message });

    it('rethrows a field-security refusal', async () => {
        const refusal = new FieldSecurityError('Secret', 'Items');
        await expect(RunViewForClient(Promise.reject(refusal), 'Items')).rejects.toBe(refusal);
    });

    it('keeps the message of a marked refusal', async () => {
        const denied = MarkClientSafeRefusal(failed('User c@example.com does not have read permissions on Items'));
        expect((await RunViewForClient(Promise.resolve(denied), 'Items')).ErrorMessage).toBe(denied.ErrorMessage);
    });
});
