import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';
import type { CodeGenConnection } from '../Database/codeGenDatabaseProvider';
import { SQLCodeGenBase } from '../Database/sql_codegen';
import { ManageMetadataBase } from '../Database/manage-metadata';

class TestableSQLCodeGen extends SQLCodeGenBase {
    public setPreloadedViews(views: Map<string, string> | null): void {
        this.existingBaseViewDefinitions = views;
    }

    public async invokeCheckBaseViewChangedInDB(
        pool: CodeGenConnection,
        entity: EntityInfo,
        generatedViewSQL: string,
    ): Promise<boolean> {
        return this.checkBaseViewChangedInDB(pool, entity, generatedViewSQL);
    }
}

const GENERATED_VIEW_SQL = `
CREATE VIEW [__mj].[vwAgentChannelParticipants]
AS
SELECT
    a.[ID],
    a.[AgentChannelID],
    a.[UserID],
    u.[Name] AS [User]
FROM
    [__mj].[AgentChannelParticipant] AS a
LEFT OUTER JOIN
    [__mj].[User] AS u
  ON
    a.[UserID] = u.[ID]
GO
GRANT SELECT ON [__mj].[vwAgentChannelParticipants] TO [cdp_UI]
`;

const UNFILTERED_VIEW_IN_DB = `CREATE OR ALTER VIEW [__mj].[vwAgentChannelParticipants_Unfiltered]
AS
SELECT
    a.[ID],
    a.[AgentChannelID],
    a.[UserID],
    u.[Name] AS [User]
FROM
    [__mj].[AgentChannelParticipant] AS a
LEFT OUTER JOIN
    [__mj].[User] AS u
  ON
    a.[UserID] = u.[ID];`;

const WRAPPED_RLS_VIEW_IN_DB = `CREATE OR ALTER VIEW [__mj].[vwAgentChannelParticipants]
AS
-- @mj-rls-rule-hash: abcdef1234567890
-- Entity: MJ: Agent Channel Participants | Operation: Read (View Wrapper)
SELECT *
FROM [__mj].[vwAgentChannelParticipants_Unfiltered]
WHERE (IS_MEMBER('mj_rls_bypass') = 1);`;

const MOCK_ENTITY = {
    Name: 'MJ: Agent Channel Participants',
    SchemaName: '__mj',
    BaseView: 'vwAgentChannelParticipants',
    GeneratedViewName: 'vwAgentChannelParticipants',
} as unknown as EntityInfo;

describe('SQLCodeGenBase.checkBaseViewChangedInDB — View-layer RLS wrapper warm-twice idempotency', () => {
    let codegen: TestableSQLCodeGen;
    const mockPool = { query: vi.fn() } as unknown as CodeGenConnection;

    beforeEach(() => {
        vi.clearAllMocks();
        ManageMetadataBase.newEntityList = [];
        ManageMetadataBase.modifiedEntityList = [];
        codegen = new TestableSQLCodeGen();
    });

    it('returns false when live base view is a View-layer RLS wrapper and _Unfiltered matches generated SQL (including trailing semicolon)', async () => {
        codegen.setPreloadedViews(
            new Map([
                ['__mj.vwagentchannelparticipants', WRAPPED_RLS_VIEW_IN_DB],
                ['__mj.vwagentchannelparticipants_unfiltered', UNFILTERED_VIEW_IN_DB],
            ]),
        );

        const changed = await codegen.invokeCheckBaseViewChangedInDB(mockPool, MOCK_ENTITY, GENERATED_VIEW_SQL);
        expect(changed).toBe(false);
    });

    it('returns true when _Unfiltered genuinely differs from generated SQL (e.g. new column added)', async () => {
        const staleUnfiltered = UNFILTERED_VIEW_IN_DB.replace('u.[Name] AS [User]', 'u.[Email] AS [User]');
        codegen.setPreloadedViews(
            new Map([
                ['__mj.vwagentchannelparticipants', WRAPPED_RLS_VIEW_IN_DB],
                ['__mj.vwagentchannelparticipants_unfiltered', staleUnfiltered],
            ]),
        );

        const changed = await codegen.invokeCheckBaseViewChangedInDB(mockPool, MOCK_ENTITY, GENERATED_VIEW_SQL);
        expect(changed).toBe(true);
    });

    it('falls back to querying _Unfiltered from DB when preloaded map is null', async () => {
        codegen.setPreloadedViews(null);
        vi.mocked(mockPool.query)
            .mockResolvedValueOnce({ recordset: [{ ViewDefinition: WRAPPED_RLS_VIEW_IN_DB }] } as never)
            .mockResolvedValueOnce({ recordset: [{ ViewDefinition: UNFILTERED_VIEW_IN_DB }] } as never);

        const changed = await codegen.invokeCheckBaseViewChangedInDB(mockPool, MOCK_ENTITY, GENERATED_VIEW_SQL);
        expect(changed).toBe(false);
        expect(mockPool.query).toHaveBeenCalledTimes(2);
    });
});
