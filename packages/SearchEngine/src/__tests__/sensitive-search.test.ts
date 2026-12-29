import { describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import type { MJSearchExecutionLogEntity } from '@memberjunction/core-entities';
import { SearchEngine } from '../generic/SearchEngine.js';

describe('Server-side sensitive search', () => {
    const log: Partial<MJSearchExecutionLogEntity> = { Save: vi.fn(async () => true) };
    class FailingSearch extends SearchEngine {
        protected override get ProviderToUse(): IMetadataProvider {
            return { GetEntityObject: vi.fn(async () => log) } as Partial<IMetadataProvider> as IMetadataProvider;
        }

        public override async Config(): Promise<void> {
            throw new Error('Provider echoed confidential phrase');
        }
    }

    it.each([true, false])('retains failure metrics and honors omission = %s', async (omit) => {
        vi.clearAllMocks();
        const user = new UserInfo(undefined, { ID: 'reader', IsActive: true });
        const result = await new FailingSearch().Search({ Query: 'confidential phrase' }, user, { OmitQueryFromExecutionLog: omit });
        expect(result.Success).toBe(false);
        expect(log.Save).toHaveBeenCalledOnce();
        expect(log.Status).toBe('Failure');
        expect(log.UserID).toBe(user.ID);
        expect(log.Query).toBe(omit ? '[omitted]' : 'confidential phrase');
        expect(log.FailureReason).toBe(omit ? 'Sensitive search failed' : 'Provider echoed confidential phrase');
    });
});
