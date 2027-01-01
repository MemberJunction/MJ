/**
 * Unit tests for ScrubEncryptedRecordChangesAction: only Owner and System users may run it, and
 * it runs as a dry run unless DryRun is explicitly false.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockScrub, mockIsSystemUser } = vi.hoisted(() => ({
    mockScrub: vi.fn(),
    mockIsSystemUser: vi.fn(),
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => <T>(target: T) => target };
});

vi.mock('@memberjunction/core', () => ({
    Metadata: class {
        static Provider = { Entities: [] };
    },
    WellKnownUserSource: { Instance: { IsSystemUser: (...args: unknown[]) => mockIsSystemUser(...args) } },
}));

vi.mock('../RecordChangeEncryptionScrubber', () => ({
    DEFAULT_SCRUB_BATCH_SIZE: 500,
    RecordChangeEncryptionScrubber: class {
        Scrub = mockScrub;
    },
}));

import type { RunActionParams } from '@memberjunction/actions-base';
import type { UserInfo } from '@memberjunction/core';
import { ScrubEncryptedRecordChangesAction } from '../actions/ScrubEncryptedRecordChangesAction';

function paramsFor(user: Partial<UserInfo> | undefined, params: Array<{ Name: string; Value: string }> = []): RunActionParams {
    return { ContextUser: user as UserInfo, Params: params } as Partial<RunActionParams> as RunActionParams;
}

const SCRUB_RESULT = {
    Success: true,
    DryRun: true,
    RowsScanned: 0,
    RowsNeedingScrub: 0,
    RowsScrubbed: 0,
    RowsFailed: 0,
    FailedRecordChangeIDs: [],
    Entities: [],
};

describe('ScrubEncryptedRecordChangesAction', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockIsSystemUser.mockReturnValue(false);
        mockScrub.mockResolvedValue(SCRUB_RESULT);
    });

    it('refuses a user who is neither Owner nor System and does not scrub', async () => {
        const result = await new ScrubEncryptedRecordChangesAction().Run(paramsFor({ ID: 'u-1', IsOwner: false }));

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('PERMISSION_DENIED');
        expect(mockScrub).not.toHaveBeenCalled();
    });

    it('refuses a call with no user', async () => {
        const result = await new ScrubEncryptedRecordChangesAction().Run(paramsFor(undefined));

        expect(result.ResultCode).toBe('PERMISSION_DENIED');
        expect(mockScrub).not.toHaveBeenCalled();
    });

    it('lets an Owner run it, as a dry run by default', async () => {
        const result = await new ScrubEncryptedRecordChangesAction().Run(paramsFor({ ID: 'u-2', IsOwner: true }));

        expect(result.Success).toBe(true);
        expect(mockScrub).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ DryRun: true }));
    });

    it('lets the System user run it and applies changes only when DryRun is false', async () => {
        mockIsSystemUser.mockReturnValue(true);

        await new ScrubEncryptedRecordChangesAction().Run(paramsFor({ ID: 'sys', IsOwner: false }, [{ Name: 'DryRun', Value: 'false' }]));

        expect(mockScrub).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ DryRun: false }));
    });
});
