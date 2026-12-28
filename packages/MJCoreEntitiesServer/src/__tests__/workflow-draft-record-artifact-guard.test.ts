import { describe, it, expect, vi } from 'vitest';
import { RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    HasWorkflowDraftRolePrivilege,
    IsWorkflowDraftRole,
    IsWorkflowReceipt,
    MJRecordArtifactEntityServer,
    RunWithWorkflowDraftRolePrivilege,
} from '../custom/MJRecordArtifactEntityServer.server';

const id = '925ee6d9-656f-4de1-b676-98b29b0f543d';
function link(role: string, stored: string): MJRecordArtifactEntityServer {
    return Object.create(MJRecordArtifactEntityServer.prototype, {
        Role: { value: role },
        IsSaved: { value: true },
        ID: { value: id },
        ResultHistory: { value: [] },
        GetFieldByName: { value: () => ({ OldValue: stored }) },
    });
}

describe('workflow role guard', () => {
    it.each(['Workflow Draft', 'workflow draft ', ' WORKFLOW DRAFT'])('blocks spoofing %s', async (role) => {
        const target = link(role, 'Notes');
        expect(await target.Save()).toBe(false);
        expect(await target.Delete()).toBe(false);
    });
    it('prevents renaming a protected link before deleting it', async () => {
        expect(IsWorkflowDraftRole('Notes')).toBe(false);
        const target = link('Notes', 'Workflow Draft');
        expect(await target.Save()).toBe(false);
        expect(await target.Delete()).toBe(false);
    });
    it('privileges just the intended instance, revoking on rollback', async () => {
        const target = link('Workflow Draft', 'Workflow Draft');
        await expect(
            RunWithWorkflowDraftRolePrivilege(target, async () => {
                expect(HasWorkflowDraftRolePrivilege(target)).toBe(true);
                expect(HasWorkflowDraftRolePrivilege(link('Notes', 'Notes'))).toBe(false);
                throw new Error('rollback');
            })
        ).rejects.toThrow('rollback');
        expect(HasWorkflowDraftRolePrivilege(target)).toBe(false);
    });
    it('finds a pin hidden by caller RLS with the system identity and fails closed on errors', async () => {
        const user = { ID: id } as UserInfo;
        const system = { ID: '1b8c3841-b356-4ee1-8d1e-86102631ad09' } as UserInfo;
        const identity = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(system);
        const query = vi
            .fn()
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: id }] })
            .mockResolvedValueOnce({ Success: false })
            .mockResolvedValueOnce({ Success: true, Results: [] });
        const view = new RunView();
        vi.spyOn(view, 'RunView').mockImplementation(query);
        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(view);
        const provider = {} as IMetadataProvider;
        expect(await IsWorkflowReceipt(id, provider, user)).toBe(true);
        expect(await IsWorkflowReceipt(id, provider, user)).toBe(true);
        expect(await IsWorkflowReceipt(id, provider, user)).toBe(false);
        expect(query).toHaveBeenCalledWith(expect.objectContaining({ Parameters: { id }, BypassCache: true }), system);
        identity.mockResolvedValue(null);
        expect(await IsWorkflowReceipt(id, provider, user)).toBe(true);
        identity.mockRestore();
        spy.mockRestore();
    });
});
