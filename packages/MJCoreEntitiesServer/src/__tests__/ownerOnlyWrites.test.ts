import { describe, it, expect, vi } from 'vitest';

/**
 * Owner-only writes on the access-defining records (ownerOnlyWrites.ts), exercised through the
 * server classes whose writes require an Owner.
 * The rule's wiring into the classes that also carry other guards is covered by their own suites.
 */

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

interface StubCaller {
    ID: string;
    Type: string;
}

vi.mock('@memberjunction/core-entities', () => {
    /** Minimal stand-in for a generated entity: Save() routes through Validate() unless ReplayOnly. */
    class StubEntity {
        public ID = 'A0B1C2D3-0000-4000-8000-000000000001';
        public IsSaved = true;
        public ContextCurrentUser: StubCaller | null = null;
        public SuperSaveCalled = false;
        public SuperDeleteCalled = false;
        public Results: Array<{ Message: string }> = [];

        protected get ActiveUser(): StubCaller | null {
            return this.ContextCurrentUser;
        }

        public Validate(): { Success: boolean; Errors: unknown[] } {
            return { Success: true, Errors: [] };
        }

        public async Save(options?: { ReplayOnly?: boolean }): Promise<boolean> {
            this.SuperSaveCalled = true;
            return options?.ReplayOnly ? true : this.Validate().Success;
        }

        public async Delete(): Promise<boolean> {
            this.SuperDeleteCalled = true;
            return true;
        }

        public RegisterResultHistoryEntry(result: { Message: string }): void {
            this.Results.push(result);
        }
    }
    return {
        MJApplicationRoleEntity: class extends StubEntity {},
        MJAuthorizationRoleEntity: class extends StubEntity {},
        MJAuthorizationEntity: class extends StubEntity {},
        MJArtifactTypeEntity: class extends StubEntity {},
        MJMCPServerEntity: class extends StubEntity {},
        MJEntityActionParamEntity: class extends StubEntity {},
        MJActionFilterEntity: class extends StubEntity {},
        MJAuthenticationProviderEntity: class extends StubEntity {},
        MJActionAuthorizationEntity: class extends StubEntity {},
    };
});

import { MJApplicationRoleEntityServer } from '../custom/MJApplicationRoleEntityServer.server.js';
import { MJAuthorizationRoleEntityServer } from '../custom/MJAuthorizationRoleEntityServer.server.js';
import { MJAuthorizationEntityServer } from '../custom/MJAuthorizationEntityServer.server.js';
import { MJArtifactTypeEntityServer } from '../custom/MJArtifactTypeEntityServer.server.js';
import { MJMCPServerEntityServer } from '../custom/MJMCPServerEntityServer.server.js';
import { MJEntityActionParamEntityServer } from '../custom/MJEntityActionParamEntityServer.server.js';
import { MJActionFilterEntityServer } from '../custom/MJActionFilterEntityServer.server.js';
import { MJAuthenticationProviderEntityServer } from '../custom/MJAuthenticationProviderEntityServer.server.js';
import { MJActionAuthorizationEntityServer } from '../custom/MJActionAuthorizationEntityServer.server.js';

const OWNER: StubCaller = { ID: '11111111-1111-1111-1111-111111111111', Type: 'Owner          ' };
const DEVELOPER: StubCaller = { ID: '22222222-2222-2222-2222-222222222222', Type: 'User' };

interface GuardHooks {
    IsSaved: boolean;
    ContextCurrentUser: StubCaller | null;
    SuperSaveCalled: boolean;
    SuperDeleteCalled: boolean;
    Results: Array<{ Message: string }>;
    Validate(): { Success: boolean; Errors: Array<{ Message: string }> };
    Save(options?: { ReplayOnly?: boolean }): Promise<boolean>;
    Delete(): Promise<boolean>;
}

const guards: Array<[string, () => GuardHooks, string]> = [
    ['MJ: Application Roles', () => Reflect.construct(MJApplicationRoleEntityServer, []), 'application role'],
    ['MJ: Authorization Roles', () => Reflect.construct(MJAuthorizationRoleEntityServer, []), 'authorization role'],
    ['MJ: Authorizations', () => Reflect.construct(MJAuthorizationEntityServer, []), 'authorization'],
    ['MJ: Artifact Types', () => Reflect.construct(MJArtifactTypeEntityServer, []), 'artifact type'],
    ['MJ: MCP Servers', () => Reflect.construct(MJMCPServerEntityServer, []), 'MCP server'],
    ['MJ: Entity Action Params', () => Reflect.construct(MJEntityActionParamEntityServer, []), 'entity action parameter'],
    ['MJ: Action Filters', () => Reflect.construct(MJActionFilterEntityServer, []), 'action filter'],
    ['MJ: Authentication Providers', () => Reflect.construct(MJAuthenticationProviderEntityServer, []), 'authentication provider'],
    ['MJ: Action Authorizations', () => Reflect.construct(MJActionAuthorizationEntityServer, []), 'action authorization'],
];

describe.each(guards)('%s — Owner-only writes', (_entity, make, noun) => {
    const as = (caller: StubCaller, isSaved = true): GuardHooks => {
        const e = make();
        e.ContextCurrentUser = caller;
        e.IsSaved = isSaved;
        return e;
    };

    it('lets an Owner create, change and delete (Type arrives space-padded)', async () => {
        expect(as(OWNER, false).Validate().Success).toBe(true);
        expect(await as(OWNER).Save()).toBe(true);
        expect(await as(OWNER).Delete()).toBe(true);
    });

    it('refuses a non-Owner creating one, naming the rule', () => {
        const result = as(DEVELOPER, false).Validate();
        expect(result.Success).toBe(false);
        expect(result.Errors[0].Message).toContain(`Only an Owner may create an ${noun}`);
    });

    it('refuses a non-Owner changing one through an ordinary Save()', async () => {
        const e = as(DEVELOPER);
        expect(await e.Save()).toBe(false);
        expect(e.Validate().Errors[0].Message).toContain(`Only an Owner may change an ${noun}`);
    });

    it('refuses a non-Owner ReplayOnly save before it reaches the write', async () => {
        const e = as(DEVELOPER);
        expect(await e.Save({ ReplayOnly: true })).toBe(false);
        expect(e.SuperSaveCalled).toBe(false);
        expect(e.Results[0].Message).toContain(`Only an Owner may replay a write to an ${noun}`);
    });

    it('refuses a non-Owner delete before it reaches the write', async () => {
        const e = as(DEVELOPER);
        expect(await e.Delete()).toBe(false);
        expect(e.SuperDeleteCalled).toBe(false);
        expect(e.Results[0].Message).toContain(`Only an Owner may delete an ${noun}`);
    });
});
