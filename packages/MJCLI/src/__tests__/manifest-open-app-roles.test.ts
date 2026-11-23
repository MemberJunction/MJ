/**
 * `mj codegen manifest` hands the generator the Open App package roles mj.config records for
 * installed apps, so a server package's dependency on a client-only package is never walked.
 */
import { describe, it, expect } from 'vitest';
import { ReadConfiguredOpenAppPackageRoles } from '../commands/codegen/manifest.js';

describe('ReadConfiguredOpenAppPackageRoles', () => {
    it('reads the server and client package names from dynamicPackages', () => {
        expect(
            ReadConfiguredOpenAppPackageRoles({
                server: [{ PackageName: '@mj-biz-apps/forms-server' }, { PackageName: '@mj-biz-apps/tasks-server' }],
                client: [{ PackageName: '@mj-biz-apps/forms-ng' }],
            }),
        ).toEqual({
            Server: ['@mj-biz-apps/forms-server', '@mj-biz-apps/tasks-server'],
            Client: ['@mj-biz-apps/forms-ng'],
        });
    });

    it('gives empty roles when nothing is configured', () => {
        expect(ReadConfiguredOpenAppPackageRoles(undefined)).toEqual({ Server: [], Client: [] });
        expect(ReadConfiguredOpenAppPackageRoles({})).toEqual({ Server: [], Client: [] });
        expect(ReadConfiguredOpenAppPackageRoles({ server: [{}], client: [{ PackageName: '' }] })).toEqual({ Server: [], Client: [] });
    });
});
