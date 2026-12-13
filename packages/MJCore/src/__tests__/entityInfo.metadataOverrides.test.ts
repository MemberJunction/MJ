import { describe, expect, it } from 'vitest';
import { EntityInfo } from '../generic/entityInfo';

function entity(over: Record<string, unknown> = {}): EntityInfo {
    return new EntityInfo({
        Name: 'MJ: AI Agents',
        BaseTable: 'AIAgent',
        BaseView: 'vwAIAgents',
        SchemaName: '__mj',
        ...over,
    });
}

describe('EntityInfo.AllowMetadataOverrides', () => {
    it('defaults to false (fail-closed) when omitted from metadata row', () => {
        const e = entity();
        expect(e.AllowMetadataOverrides).toBe(false);
    });

    it('populates from the metadata row via BaseInfo.copyInitData', () => {
        const e = entity({ AllowMetadataOverrides: true });
        expect(e.AllowMetadataOverrides).toBe(true);
    });

    it('remains independent of API permission and direct-SQL opt-in flags', () => {
        const e = entity({
            AllowCreateAPI: true,
            AllowUpdateAPI: true,
            AllowDeleteAPI: true,
            AllowDirectSQLInsert: true,
            AllowDirectSQLUpdate: true,
            AllowDirectSQLDelete: true,
        });
        expect(e.AllowMetadataOverrides).toBe(false);
    });
});
