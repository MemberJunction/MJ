import { AssertRunViewNotTruncated, RunView } from '@memberjunction/core';
import type { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type { IntegrationCheckContext } from '@memberjunction/testing-integration';

/** Remove only IT74's synthetic runs after their referencing tasks. Retain IDs until absence is verified. */
export async function CleanupTaskGraphRuns(ctx: Pick<IntegrationCheckContext, 'Provider' | 'User'>, ids: string[]): Promise<void> {
    const entity = 'MJ: AI Agent Runs';
    while (ids.length) {
        const id = ids[ids.length - 1];
        if (!IsValidUUID(id)) throw new Error('IT74 recorded an invalid synthetic run ID.');
        const read = async () => {
            const result = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJAIAgentRunEntity>({
                EntityName: entity, ExtraFilter: `ID='${id}'`, ResultType: 'entity_object', BypassCache: true,
            }, ctx.User);
            const rows = AssertRunViewNotTruncated(result, { EntityName: entity, OperationName: 'IT74 cleanup' });
            if (rows.length > 1 || (rows.length && !UUIDsEqual(rows[0].ID, id))) {
                throw new Error(`IT74 could not identify synthetic run ${id}.`);
            }
            return rows[0];
        };
        const run = await read();
        if (run) {
            if (!await run.Delete()) throw new Error(`IT74 could not delete run ${id}: ${run.LatestResult?.CompleteMessage ?? 'unknown'}`);
            if (await read()) throw new Error(`IT74 synthetic run ${id} remains after deletion.`);
        }
        // A prior teardown may have deleted the row before its verification read failed.
        ids.pop();
    }
}
