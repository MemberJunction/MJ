import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CODEGEN_CONFIG } from '../Config/config.js';

describe('Default new-entity permissions exclude implicit UI read access', () => {
    it('omits UI from DEFAULT_CODEGEN_CONFIG.newEntityDefaults.PermissionDefaults.Permissions', () => {
        const perms = DEFAULT_CODEGEN_CONFIG.newEntityDefaults?.PermissionDefaults?.Permissions ?? [];
        expect(perms.some(p => p.RoleName.toLowerCase() === 'ui')).toBe(false);
        expect(perms.some(p => p.RoleName === 'Developer')).toBe(true);
        expect(perms.some(p => p.RoleName === 'Integration')).toBe(true);
    });

    it('omits UI from shipped CLI, CodeGenAPI, and Docker default configs', () => {
        const repoRoot = resolve(__dirname, '../../../..');
        const cliConfig = readFileSync(resolve(repoRoot, 'packages/MJCLI/mj.config.cjs'), 'utf8');
        const dockerConfig = readFileSync(resolve(repoRoot, 'docker/MJAPI/docker.config.cjs'), 'utf8');
        const apiConfig = JSON.parse(readFileSync(resolve(repoRoot, 'packages/MJCodeGenAPI/config.json'), 'utf8')) as {
            newEntityDefaults?: { PermissionDefaults?: { Permissions?: Array<{ RoleName: string }> } };
        };

        expect(cliConfig).not.toMatch(/RoleName:\s*'UI'/);
        expect(dockerConfig).not.toMatch(/RoleName:\s*'UI'/);
        const apiPerms = apiConfig.newEntityDefaults?.PermissionDefaults?.Permissions ?? [];
        expect(apiPerms.some(p => p.RoleName.toLowerCase() === 'ui')).toBe(false);
    });
});
