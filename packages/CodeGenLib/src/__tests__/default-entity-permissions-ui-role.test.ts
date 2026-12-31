import { describe, expect, it } from 'vitest';
import { DEFAULT_CODEGEN_CONFIG } from '../Config/config';

describe('default entity permissions', () => {
    it('omits implicit UI role grants from DEFAULT_CODEGEN_CONFIG', () => {
        const perms = DEFAULT_CODEGEN_CONFIG.newEntityDefaults?.PermissionDefaults?.Permissions ?? [];
        expect(perms.find((p) => p.RoleName === 'UI')).toBeUndefined();
        expect(perms.find((p) => p.RoleName === 'Developer')).toBeDefined();
        expect(perms.find((p) => p.RoleName === 'Integration')).toBeDefined();
    });
});
