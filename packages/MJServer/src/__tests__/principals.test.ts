/**
 * ResolveServerPrincipal: the user in-process server work (startup engines, RSU, in-process
 * CodeGen) runs as when there is no caller.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockLogError, mockUsers, SYSTEM_USER_ID } = vi.hoisted(() => ({
    mockLogError: vi.fn(),
    mockUsers: [] as Array<Record<string, unknown>>,
    SYSTEM_USER_ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E',
}));

vi.mock('@memberjunction/core', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/core')>()),
    LogError: mockLogError,
}));

vi.mock('@memberjunction/sqlserver-dataprovider', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/sqlserver-dataprovider')>()),
    UserCache: {
        Instance: {
            get Users() {
                return mockUsers;
            },
            get SYSTEM_USER_ID() {
                return SYSTEM_USER_ID;
            },
        },
    },
}));

const SYSTEM = { ID: SYSTEM_USER_ID, Name: 'System', Email: 'not.set@nowhere.com', Type: 'Owner          ', IsActive: true };
const HOST_ADMIN = { ID: 'AAAA1111-0000-0000-0000-000000000001', Name: 'jane.admin@acme.com', Email: 'jane.admin@acme.com', Type: 'Owner', IsActive: true };

/** Fresh module per test: the de-duplication state is module-scoped by design. */
async function loadSubject() {
    vi.resetModules();
    return import('../auth/principals.js');
}

beforeEach(() => {
    vi.clearAllMocks();
    mockUsers.length = 0;
    mockUsers.push(SYSTEM, HOST_ADMIN);
});

describe('ResolveServerPrincipal', () => {
    it('returns the active system user without logging', async () => {
        const { ResolveServerPrincipal } = await loadSubject();
        expect(ResolveServerPrincipal('RSU pending work')).toBe(SYSTEM);
        expect(mockLogError).not.toHaveBeenCalled();
    });

    it('falls back to the lowest-ID active Owner, matching the space-padded Type', async () => {
        mockUsers.length = 0;
        const laterOwner = { ...HOST_ADMIN, ID: 'BBBB1111-0000-0000-0000-000000000001', Type: 'Owner          ' };
        const inactiveOwner = { ...HOST_ADMIN, ID: '0000AAAA-0000-0000-0000-000000000001', IsActive: false };
        const plainUser = { ...HOST_ADMIN, ID: '00000000-0000-0000-0000-000000000001', Type: 'User           ' };
        mockUsers.push(plainUser, laterOwner, inactiveOwner, { ...HOST_ADMIN, Type: 'Owner          ' });
        const { ResolveServerPrincipal } = await loadSubject();

        expect(ResolveServerPrincipal('RSU CodeGen')?.ID).toBe(HOST_ADMIN.ID);
    });

    it('skips an inactive system user', async () => {
        mockUsers.length = 0;
        mockUsers.push({ ...SYSTEM, IsActive: false }, HOST_ADMIN);
        const { ResolveServerPrincipal } = await loadSubject();

        expect(ResolveServerPrincipal('RSU CodeGen')?.ID).toBe(HOST_ADMIN.ID);
    });

    it('returns null and logs once per purpose when there is no system user and no active Owner', async () => {
        mockUsers.length = 0;
        mockUsers.push({ ...HOST_ADMIN, Type: 'User           ' });
        const { ResolveServerPrincipal } = await loadSubject();

        expect(ResolveServerPrincipal('RSU CodeGen')).toBeNull();
        expect(ResolveServerPrincipal('RSU CodeGen')).toBeNull();
        expect(mockLogError).toHaveBeenCalledTimes(1);
        expect(String(mockLogError.mock.calls[0][0])).toContain('RSU CodeGen');
    });
});
