/**
 * Deleting a user removes their role memberships and personal setup rows with them, in one
 * transaction group, so a refusal anywhere leaves everything as it was.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, TRANSACTION_ROLLED_BACK_MESSAGE, type IMetadataProvider } from '@memberjunction/core';
import type { MJUserEntity } from '@memberjunction/core-entities';
import { DeleteUsersWithSetup, USER_SETUP_ENTITIES } from '../user-deletion';

/** A row that records the order it was deleted in and whether it is still enrolled in a group. */
class FakeRow {
    public TransactionGroup: object | null = null;
    public LatestResult: { Success: boolean; CompleteMessage: string } | null = null;
    constructor(
        public readonly Label: string,
        private readonly deletes: string[],
        private readonly refuse = false,
        public readonly EntityInfo = { Name: Label },
        public readonly ID = Label,
        public readonly Name = Label
    ) {}
    public async Delete(): Promise<boolean> {
        this.deletes.push(this.Label);
        if (this.refuse) {
            this.LatestResult = { Success: false, CompleteMessage: 'refused by the server' };
        }
        return !this.refuse;
    }
}

function setUp(options: { refuseUser?: boolean; submitResult?: boolean } = {}) {
    const deletes: string[] = [];
    const userRole = new FakeRow('MJ: User Roles', deletes);
    const setting = new FakeRow('MJ: User Settings', deletes);
    const user = new FakeRow('Ada', deletes, options.refuseUser ?? false);
    const runViews = vi.fn().mockResolvedValue(
        USER_SETUP_ENTITIES.map((name) => ({
            Success: true,
            Results: name === 'MJ: User Roles' ? [userRole] : name === 'MJ: User Settings' ? [setting] : [],
        }))
    );
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as unknown as RunView);
    const submit = vi.fn().mockResolvedValue(options.submitResult ?? true);
    const provider = { CreateTransactionGroup: vi.fn().mockResolvedValue({ Submit: submit }) } as unknown as IMetadataProvider;
    return { deletes, userRole, setting, user, submit, provider, runViews };
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('DeleteUsersWithSetup', () => {
    it('deletes the setup rows before the user, in one group, and releases them afterwards', async () => {
        const { deletes, userRole, setting, user, submit, provider } = setUp();

        expect(await DeleteUsersWithSetup(provider, [user as unknown as MJUserEntity])).toBeNull();

        expect(deletes).toEqual(['MJ: User Roles', 'MJ: User Settings', 'Ada']);
        expect(submit).toHaveBeenCalledOnce();
        for (const row of [userRole, setting, user]) {
            expect(row.TransactionGroup).toBeNull();
        }
    });

    it('submits nothing when a row is refused, and names it', async () => {
        const { submit, user, provider } = setUp({ refuseUser: true });

        const failure = await DeleteUsersWithSetup(provider, [user as unknown as MJUserEntity]);

        expect(submit).not.toHaveBeenCalled();
        expect(failure).toContain('Nothing was deleted.');
        expect(failure).toContain('Ada: refused by the server');
        expect(failure).toContain('Deactivate the account instead');
    });

    it('names only the change that failed when the server rolls the group back', async () => {
        const { userRole, setting, user, provider } = setUp({ submitResult: false });
        userRole.LatestResult = { Success: false, CompleteMessage: TRANSACTION_ROLLED_BACK_MESSAGE };
        setting.LatestResult = { Success: false, CompleteMessage: TRANSACTION_ROLLED_BACK_MESSAGE };
        user.LatestResult = { Success: false, CompleteMessage: 'other records still reference it (Audit Logs via User ID)' };

        const failure = await DeleteUsersWithSetup(provider, [user as unknown as MJUserEntity]) ?? '';

        expect(failure).toContain('Ada: other records still reference it');
        expect(failure).not.toContain(TRANSACTION_ROLLED_BACK_MESSAGE);
    });
});
