import { describe, it, expect } from 'vitest';
import { CountStorageAccountGrants, DescribeStorageAccountAccess, DescribeUneditedStorageGrants } from './storage-account-access';

describe('storage account access labels', () => {
    it('reads "Owner Only (No Grants)" when the account has no grants at all', () => {
        expect(DescribeStorageAccountAccess(CountStorageAccountGrants([]))).toBe('Owner Only (No Grants)');
    });

    it('names each kind of grant instead of counting them all as roles', () => {
        const counts = CountStorageAccountGrants([{ Type: 'Role' }, { Type: 'User' }, { Type: 'Everyone' }]);
        expect(DescribeStorageAccountAccess(counts)).toBe('Everyone · 1 role · 1 user');
        expect(DescribeStorageAccountAccess(CountStorageAccountGrants([{ Type: 'Role' }, { Type: 'Role' }]))).toBe('2 roles');
    });

    it('tells the account editor which grants it leaves in place: User grants only', () => {
        expect(DescribeUneditedStorageGrants(CountStorageAccountGrants([{ Type: 'Role' }, { Type: 'Everyone' }]))).toBeNull();
        const note = DescribeUneditedStorageGrants(CountStorageAccountGrants([{ Type: 'Everyone' }, { Type: 'User' }, { Type: 'User' }]));
        expect(note).toContain('2 users');
        expect(note).toContain('grants access to 2 users.');
        expect(note).toContain('Saving keeps those grants');
    });
});
