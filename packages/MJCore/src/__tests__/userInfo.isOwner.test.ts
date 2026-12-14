import { describe, it, expect } from 'vitest';
import { UserInfo } from '../generic/securityInfo';

describe('UserInfo.IsOwner', () => {
    it('is true for a space-padded or differently-cased Owner type', () => {
        expect(new UserInfo(undefined, { ID: 'u1', Type: 'Owner          ' }).IsOwner).toBe(true);
        expect(new UserInfo(undefined, { ID: 'u2', Type: 'OWNER' }).IsOwner).toBe(true);
    });

    it('is false for a User type or no type at all', () => {
        expect(new UserInfo(undefined, { ID: 'u3', Type: 'User' }).IsOwner).toBe(false);
        expect(new UserInfo(undefined, { ID: 'u4' }).IsOwner).toBe(false);
    });
});
