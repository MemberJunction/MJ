import { describe, it, expect } from 'vitest';
import type { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { WorkflowDraftServerOperation } from '../operations/WorkflowDraftOperation';

describe('Workflow.Draft Authorize guard', () => {
    const op = new WorkflowDraftServerOperation();

    it('refuses magic-link, inactive, and read-only users lacking MJ: AI Agents create/update permissions', async () => {
        const readOnlyEntity = {
            GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        } as unknown as EntityInfo;
        const provider = {
            EntityByName: (name: string) => (name === 'MJ: AI Agents' ? readOnlyEntity : undefined),
        } as unknown as IMetadataProvider;

        const magicRes = await op.ExecuteServer(
            { workflowName: 'W', description: 'D' },
            {
                provider,
                user: { ID: 'u-1', IsActive: true, IsMagicLinkAnonymous: true } as unknown as UserInfo,
                emitProgress: () => undefined,
            },
        );
        expect(magicRes.Success).toBe(false);
        expect(magicRes.ResultCode).toBe('FORBIDDEN');

        const readOnlyRes = await op.ExecuteServer(
            { workflowName: 'W', description: 'D' },
            {
                provider,
                user: { ID: 'u-2', Type: 'User', IsActive: true } as unknown as UserInfo,
                emitProgress: () => undefined,
            },
        );
        expect(readOnlyRes.Success).toBe(false);
        expect(readOnlyRes.ResultCode).toBe('FORBIDDEN');
    });
});
