import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
//
// `initializeOAuth` succeeds and hands back a tenant token, so every test here is
// about what happens *after* the CompanyIntegration resolved — which token the
// calls end up using, and what reaches the createPost mutation.
// ---------------------------------------------------------------------------

const TENANT_TOKEN = 'tenant-company-integration-token';

vi.mock('@memberjunction/actions', () => ({
    BaseAction: class BaseAction {},
    BaseOAuthAction: class BaseOAuthAction {
        protected oauthParams: unknown[] = [{ Name: 'CompanyIntegrationID', Type: 'Input', Value: null }];
        public initializeOAuthCalls: unknown[] = [];
        protected async initializeOAuth(companyIntegrationId: string): Promise<boolean> {
            this.initializeOAuthCalls.push(companyIntegrationId);
            return true;
        }
        protected getAccessToken(): string | null {
            return TENANT_TOKEN;
        }
        protected getCustomAttribute(): string | null {
            return null;
        }
        protected getParamValue(params: Array<{ Name: string; Value: unknown }>, name: string): unknown {
            return params.find(p => p.Name === name)?.Value ?? null;
        }
    },
    OAuth2Manager: class OAuth2Manager {},
}));

vi.mock('@memberjunction/global', () => ({
    RegisterClass: () => (target: unknown) => target,
    UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) =>
        Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase()),
}));

/**
 * Stands in for `CredentialEngine`, which extends `BaseEngine` and reaches for a provider these
 * suites deliberately do not have.
 *
 * `rows` is what the engine has cached; `values` is what `GetCredential` resolves to. Both are
 * settable per test. `GetCredential` is a spy, so "did the credential path go through the engine"
 * is itself an assertion — a regression to a raw `RunView` would show up as it never being called.
 */
const credentialStore = {
    rows: [] as Array<{ ID: string; Name: string; IsActive: boolean; CredentialTypeID?: string; CredentialType?: string }>,
    types: [
        { ID: 'type-buffer', Name: 'Buffer' },
        { ID: 'type-api-key', Name: 'API Key' },
        { ID: 'type-api-key-endpoint', Name: 'API Key with Endpoint' },
        { ID: 'type-oauth2-cc', Name: 'OAuth2 Client Credentials' },
        { ID: 'type-oauth2-pw', Name: 'OAuth2 Password Grant' },
        { ID: 'type-mcp', Name: 'MCP OAuth Token' },
    ] as Array<{ ID: string; Name: string }>,
    values: {} as Record<string, string>,
    config: vi.fn(async () => undefined),
    getCredential: vi.fn(async () => ({ values: credentialStore.values })),
};

const permissionState = {
    canReadCredentials: false,
    alsImpersonated: false,
};

/**
 * `CredentialEngine` is mocked, not exercised: it extends `BaseEngine` and reaches for a provider,
 * which these suites deliberately do not have. What IS asserted is that the credential path goes
 * THROUGH the engine — `GetCredential` is a spy, so a regression back to a raw `RunView` would show
 * up as this never being called.
 */
vi.mock('@memberjunction/credentials', () => ({
  CredentialEngine: {
    Instance: {
      Config: (...args: unknown[]) => credentialStore.config(...args),
      get Credentials() {
        return credentialStore.rows;
      },
      get CredentialTypes() {
        return credentialStore.types;
      },
      GetCredential: (...args: unknown[]) => credentialStore.getCredential(...args),
      getCredential: (...args: unknown[]) => credentialStore.getCredential(...args),
    },
  },
}));

vi.mock('@memberjunction/core', () => {
    const MetadataMock = vi.fn();
    (MetadataMock as unknown as { Provider: unknown }).Provider = {
        EntityByName: (name: string) =>
            name.trim().toLowerCase() === 'mj: credentials'
                ? {
                      ID: 'cred-entity-id',
                      Name: 'MJ: Credentials',
                      CheckPermissions: () => permissionState.canReadCredentials,
                  }
                : undefined,
    };
    return {
        UserInfo: class UserInfo {},
        Metadata: MetadataMock,
        EntityPermissionType: { Read: 'Read', Create: 'Create', Update: 'Update', Delete: 'Delete' },
        ImpersonationEntityPolicy: {
            Instance: {
                IsImpersonated: () => permissionState.alsImpersonated,
            },
        },
        IsAnonymousPrincipal: (u: { ID?: string; IsMagicLinkAnonymous?: boolean; WidgetGuestContext?: unknown } | null | undefined) =>
            !u || u.IsMagicLinkAnonymous === true || Boolean(u.WidgetGuestContext) || u.ID === '273910DF-28F1-45C1-A8F8-6E9AD8E5F008',
        IsOwnerOrSystemUser: (u: { ID?: string; Type?: string; IsOwner?: boolean } | null | undefined) =>
            Boolean(u && (u.IsOwner === true || u.Type?.toLowerCase() === 'owner' || u.ID === 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E')),
        LogStatus: vi.fn(),
        LogError: vi.fn(),
        RunView: class RunView {
            public async RunView(): Promise<unknown> {
                return { Success: true, Results: [] };
            }
        },
    };
});

vi.mock('@memberjunction/core-entities', () => ({
    MJCompanyIntegrationEntity: class MJCompanyIntegrationEntity {},
}));

vi.mock('@memberjunction/actions-base', () => ({}));

vi.mock('axios', () => ({
    default: { post: vi.fn(), isAxiosError: vi.fn(() => false) },
}));

import { BufferCreatePostAction } from '../providers/buffer/actions/create-post.action';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface GraphQLCall {
    token: string | null;
    variables: Record<string, unknown> | undefined;
}

/**
 * The action with its one network method replaced. `executeGraphQL` is the single
 * point every Buffer call funnels through, so recording the token it resolved at
 * that moment is exactly the assertion the credential override needs.
 */
class TestCreatePostAction extends BufferCreatePostAction {
    public Calls: GraphQLCall[] = [];
    public FailWith: Error | null = null;

    protected override async executeGraphQL<T>(_query: string, variables?: Record<string, unknown>): Promise<T> {
        this.Calls.push({ token: this.getAccessToken(), variables });
        if (this.FailWith) throw this.FailWith;
        const input = (variables?.input ?? {}) as { channelId?: string; text?: string };
        return {
            createPost: {
                post: {
                    id: `post-${this.Calls.length}`,
                    text: input.text ?? '',
                    status: 'buffer',
                    dueAt: null,
                    sentAt: null,
                    createdAt: '2026-08-05T00:00:00Z',
                    updatedAt: '2026-08-05T00:00:00Z',
                    channelId: input.channelId ?? '',
                    channelService: 'linkedin',
                    schedulingType: 'automatic',
                    via: 'api',
                    assets: null,
                    tags: [],
                },
            },
        } as T;
    }
}

type Params = { Params: Array<{ Name: string; Type: string; Value: unknown }>; ContextUser: unknown };

const AUTHORIZED_OWNER_USER = {
    ID: 'aaaaaaaa-1111-4111-8111-111111111111',
    Name: 'Org Owner',
    Email: 'owner@contoso.com',
    Type: 'Owner',
    IsOwner: true,
};

const UNPRIVILEGED_UI_USER = {
    ID: 'bbbbbbbb-2222-4222-8222-222222222222',
    Name: 'Regular UI User',
    Email: 'ui@contoso.com',
    Type: 'User',
    IsOwner: false,
};

async function run(
    inputs: Record<string, unknown>,
    configure?: (a: TestCreatePostAction) => void,
    contextUser: unknown = AUTHORIZED_OWNER_USER,
) {
    const action = new TestCreatePostAction();
    configure?.(action);
    const params: Params = {
        Params: Object.entries(inputs).map(([Name, Value]) => ({ Name, Value, Type: 'Input' })),
        ContextUser: contextUser,
    };
    const result = await (action as unknown as {
        InternalRunAction(p: Params): Promise<{ Success: boolean; ResultCode?: string; Message?: string }>;
    }).InternalRunAction(params);
    return { result, action, params };
}

/** The `input` object of the nth createPost mutation. */
function mutationInput(action: TestCreatePostAction, index = 0): Record<string, unknown> {
    return action.Calls[index].variables?.input as Record<string, unknown>;
}

/** An active credential the engine can resolve, carrying `values`. */
function credentialRow(
    values: Record<string, string>,
    opts: { active?: boolean; credentialTypeId?: string; credentialType?: string } = {},
) {
    credentialStore.rows = [{
        ID: 'cred-1',
        Name: 'Employee Buffer',
        IsActive: opts.active !== false,
        CredentialTypeID: opts.credentialTypeId ?? 'type-buffer',
        CredentialType: opts.credentialType ?? 'Buffer',
    }];
    credentialStore.values = values;
}

const BASE = { CompanyIntegrationID: 'ci-1', ChannelIDs: ['chan-1'], Content: 'Hello' };

beforeEach(() => {
    credentialStore.rows = [];
    credentialStore.values = {};
    permissionState.canReadCredentials = false;
    permissionState.alsImpersonated = false;
    credentialStore.config.mockClear();
    credentialStore.getCredential.mockClear();
});

// ---------------------------------------------------------------------------
// Identity: whose token the calls are made with
// ---------------------------------------------------------------------------

describe('Buffer CredentialID — acting as another identity', () => {
    it("uses the CompanyIntegration's own token when no CredentialID is given", async () => {
        const { result, action } = await run(BASE);
        expect(result.Success).toBe(true);
        expect(action.Calls[0].token).toBe(TENANT_TOKEN);
        // Nothing should have been asked of the credential store at all.
        expect(credentialStore.getCredential).not.toHaveBeenCalled();
    });

    it('uses the credential token when a CredentialID is given', async () => {
        credentialRow({ accessToken: 'employee-personal-token' });
        const { result, action } = await run({ ...BASE, CredentialID: 'cred-1' });
        expect(result.Success).toBe(true);
        expect(action.Calls[0].token).toBe('employee-personal-token');
    });

    it('still requires CompanyIntegrationID, which says which integration this is', async () => {
        credentialRow({ accessToken: 'employee-personal-token' });
        const { result } = await run({ ChannelIDs: ['chan-1'], Content: 'Hello', CredentialID: 'cred-1' });
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('MISSING_PARAM');
    });

    it('resolves through CredentialEngine, so the access is audited', async () => {
        // The engine's getCredential writes an MJ: Audit Logs row and stamps LastUsedAt. For a
        // feature whose whole purpose is publishing as SOMEONE ELSE, that record is the point --
        // so "went through the engine" is asserted directly rather than assumed.
        credentialRow({ accessToken: 'tok' });
        await run({ ...BASE, CredentialID: 'cred-1' });
        expect(credentialStore.getCredential).toHaveBeenCalledTimes(1);
        expect(credentialStore.getCredential.mock.calls[0][1]).toMatchObject({
            credentialId: 'cred-1',
            subsystem: 'Buffer',
        });
    });

    it('refuses an INACTIVE credential, which the engine does not check on the by-id path', async () => {
        // CredentialEngine filters IsActive on its by-NAME path only; this resolves by ID. Dropping
        // the explicit check while adopting the engine would have silently widened what is accepted.
        credentialRow({ accessToken: 'tok' }, { active: false });
        const { result, action } = await run({ ...BASE, CredentialID: 'cred-1' });
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('INVALID_CREDENTIAL');
        expect(result.Message).toMatch(/not active/);
        expect(action.Calls).toHaveLength(0);
        expect(credentialStore.getCredential).not.toHaveBeenCalled();
    });

    it('fails rather than falling back to the tenant token when the credential is missing', async () => {
        // Falling back would publish under the wrong identity with nothing to notice.
        credentialStore.rows = [];
        const { result, action } = await run({ ...BASE, CredentialID: 'cred-1' });
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('INVALID_CREDENTIAL');
        expect(result.Message).toMatch(/not found/);
        expect(action.Calls).toHaveLength(0);
    });

    it('fails when the engine cannot resolve the credential', async () => {
        // Previously this asserted a decrypt-shaped message from a manual JSON.parse. The engine
        // owns parsing and schema validation now, so what matters is that a resolution failure is
        // fatal rather than a silent fallback to the tenant token.
        credentialRow({ accessToken: 'tok' });
        credentialStore.getCredential.mockRejectedValueOnce(new Error('values failed schema validation'));
        const { result, action } = await run({ ...BASE, CredentialID: 'cred-1' });
        expect(result.ResultCode).toBe('INVALID_CREDENTIAL');
        expect(result.Message).toMatch(/could not be resolved/);
        expect(action.Calls).toHaveLength(0);
    });

    it('fails when the credential carries neither accessToken nor apiKey', async () => {
        credentialRow({ unrelatedField: 'wrong-field' });
        const { result } = await run({ ...BASE, CredentialID: 'cred-1' });
        expect(result.ResultCode).toBe('INVALID_CREDENTIAL');
        expect(result.Message).toMatch(/no accessToken or apiKey/);
    });

    it('fails on empty or whitespace-only accessToken/apiKey rather than sending an empty bearer header', async () => {
        credentialRow({ accessToken: '' });
        const emptyAccess = await run({ ...BASE, CredentialID: 'cred-1' });
        expect(emptyAccess.result.ResultCode).toBe('INVALID_CREDENTIAL');

        credentialRow({ apiKey: '   ' }, { credentialTypeId: 'type-api-key', credentialType: 'API Key' });
        const blankApiKey = await run({ ...BASE, CredentialID: 'cred-1' });
        expect(blankApiKey.result.ResultCode).toBe('INVALID_CREDENTIAL');
    });

    it('applies the credential token to every channel in a multi-channel post', async () => {
        credentialRow({ accessToken: 'employee-personal-token' });
        const { action } = await run({ ...BASE, ChannelIDs: ['chan-1', 'chan-2', 'chan-3'], CredentialID: 'cred-1' });
        expect(action.Calls).toHaveLength(3);
        expect(action.Calls.map(c => c.token)).toEqual(Array(3).fill('employee-personal-token'));
    });

    it('does not leak one action run\'s credential token into another', async () => {
        credentialRow({ accessToken: 'employee-personal-token' });
        await run({ ...BASE, CredentialID: 'cred-1' });

        const { action } = await run(BASE);
        expect(action.Calls[0].token).toBe(TENANT_TOKEN);
    });

    it('advertises CredentialID as an input param', () => {
        const names = new TestCreatePostAction().Params.map(p => p.Name);
        expect(names).toContain('CredentialID');
    });

    it('F-05: rejects an unprivileged UI user attempting to hijack another user or org credential via CredentialID', async () => {
        credentialRow({ accessToken: 'victim-personal-token' });
        const { result, action } = await run({ ...BASE, CredentialID: 'cred-1' }, undefined, UNPRIVILEGED_UI_USER);
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('INSUFFICIENT_PERMISSIONS');
        expect(action.Calls).toHaveLength(0);
        expect(credentialStore.getCredential).not.toHaveBeenCalled();
    });

    it('F-05: permits a non-Owner user who holds explicit MJ: Credentials Read permission', async () => {
        permissionState.canReadCredentials = true;
        credentialRow({ accessToken: 'authorized-buffer-token' });
        const { result, action } = await run({ ...BASE, CredentialID: 'cred-1' }, undefined, UNPRIVILEGED_UI_USER);
        expect(result.Success).toBe(true);
        expect(action.Calls[0].token).toBe('authorized-buffer-token');
        expect(credentialStore.getCredential.mock.calls[0][1]).toMatchObject({
            requireCallerAuthorization: true,
            subsystem: 'Buffer',
        });
    });

    it('F-05: rejects anonymous and impersonated callers supplying CredentialID', async () => {
        credentialRow({ accessToken: 'secret-token' });
        const anonResult = await run(
            { ...BASE, CredentialID: 'cred-1' },
            undefined,
            { ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008', IsMagicLinkAnonymous: true },
        );
        expect(anonResult.result.Success).toBe(false);
        expect(anonResult.result.ResultCode).toBe('INSUFFICIENT_PERMISSIONS');

        const impResult = await run(
            { ...BASE, CredentialID: 'cred-1' },
            undefined,
            { ...AUTHORIZED_OWNER_USER, ImpersonationContext: { Mode: 'ActAs', TargetUserID: AUTHORIZED_OWNER_USER.ID } },
        );
        expect(impResult.result.Success).toBe(false);
        expect(impResult.result.ResultCode).toBe('INSUFFICIENT_PERMISSIONS');
        expect(credentialStore.getCredential).not.toHaveBeenCalled();
    });

    it('F-05: rejects a non-Buffer credential type (e.g. MCP OAuth Token) even when it carries an accessToken', async () => {
        credentialRow(
            { accessToken: 'victim-mcp-oauth-token' },
            { credentialTypeId: 'type-mcp', credentialType: 'MCP OAuth Token' },
        );
        const { result, action } = await run({ ...BASE, CredentialID: 'cred-1' });
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('INVALID_CREDENTIAL');
        expect(result.Message).toMatch(/not permitted for Buffer/);
        expect(action.Calls).toHaveLength(0);
        expect(credentialStore.getCredential).not.toHaveBeenCalled();
    });

    it('F-05: rejects a credential carrying another user ownerUserId', async () => {
        credentialRow({ accessToken: 'other-user-token', ownerUserId: UNPRIVILEGED_UI_USER.ID });
        const { result, action } = await run({ ...BASE, CredentialID: 'cred-1' });
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('INVALID_CREDENTIAL');
        expect(result.Message).toMatch(/belongs to another user/);
        expect(action.Calls).toHaveLength(0);
    });

    it('P1-2: rejects ALS-impersonated callers via ImpersonationEntityPolicy even without UserInfo.ImpersonationContext', async () => {
        permissionState.alsImpersonated = true;
        credentialRow({ accessToken: 'secret-token' });
        const { result, action } = await run({ ...BASE, CredentialID: 'cred-1' }, undefined, AUTHORIZED_OWNER_USER);
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('INSUFFICIENT_PERMISSIONS');
        expect(action.Calls).toHaveLength(0);
        expect(credentialStore.getCredential).not.toHaveBeenCalled();
    });

    it('P1-5 & P1-10: accepts real seeded MJ credential types including API Key / API Key with Endpoint carrying apiKey', async () => {
        // Seeded 'API Key' and 'API Key with Endpoint' schemas store the secret in `apiKey`
        credentialRow(
            { apiKey: 'buf-key-123' },
            { credentialTypeId: 'type-api-key', credentialType: 'API Key' },
        );
        const apiKeyRun = await run({ ...BASE, CredentialID: 'cred-1' });
        expect(apiKeyRun.result.Success).toBe(true);
        expect(apiKeyRun.action.Calls[0].token).toBe('buf-key-123');

        credentialRow(
            { apiKey: '  buf-endpoint-key-456  ' },
            { credentialTypeId: 'type-api-key-endpoint', credentialType: 'API Key with Endpoint' },
        );
        const endpointKeyRun = await run({ ...BASE, CredentialID: 'cred-1' });
        expect(endpointKeyRun.result.Success).toBe(true);
        expect(endpointKeyRun.action.Calls[0].token).toBe('buf-endpoint-key-456');

        // OAuth2 seeded types carrying `accessToken` also continue to work
        const oauthTypes = [
            { id: 'type-oauth2-cc', name: 'OAuth2 Client Credentials' },
            { id: 'type-oauth2-pw', name: 'OAuth2 Password Grant' },
        ];
        for (const seeded of oauthTypes) {
            credentialRow(
                { accessToken: `tok-${seeded.id}` },
                { credentialTypeId: seeded.id, credentialType: seeded.name },
            );
            const { result, action } = await run({ ...BASE, CredentialID: 'cred-1' });
            expect(result.Success).toBe(true);
            expect(action.Calls[0].token).toBe(`tok-${seeded.id}`);
        }
    });
});

// ---------------------------------------------------------------------------
// PlatformMetadata
// ---------------------------------------------------------------------------

describe('Buffer PlatformMetadata — per-service extras', () => {
    it('sends no metadata when none was given', async () => {
        // Undefined, like the sibling `dueAt`/`assets` inputs — JSON serialization
        // drops it, so nothing reaches Buffer.
        const { action } = await run(BASE);
        expect(mutationInput(action).metadata).toBeUndefined();
        expect(JSON.parse(JSON.stringify(mutationInput(action)))).not.toHaveProperty('metadata');
    });

    it('passes an object through untouched', async () => {
        const metadata = { linkedin: { annotations: [{ entity: 'urn:li:organization:1', start: 0, length: 5 }] } };
        const { action } = await run({ ...BASE, PlatformMetadata: metadata });
        expect(mutationInput(action).metadata).toEqual(metadata);
    });

    it('accepts a JSON string, which is how UI and agent inputs arrive', async () => {
        const { action } = await run({ ...BASE, PlatformMetadata: '{"linkedin":{"annotations":[]}}' });
        expect(mutationInput(action).metadata).toEqual({ linkedin: { annotations: [] } });
    });

    it('treats an empty string as absent rather than as bad input', async () => {
        const { result, action } = await run({ ...BASE, PlatformMetadata: '' });
        expect(result.Success).toBe(true);
        expect(mutationInput(action).metadata).toBeUndefined();
    });

    it('fails on unparseable JSON instead of silently posting without the metadata', async () => {
        // Dropping it would publish plain text where the caller composed a mention.
        const { result, action } = await run({ ...BASE, PlatformMetadata: '{linkedin:' });
        expect(result.Success).toBe(false);
        expect(result.Message).toMatch(/not valid JSON/);
        expect(action.Calls).toHaveLength(0);
    });

    it('rejects a non-object, since Buffer keys metadata by service name', async () => {
        for (const bad of [['linkedin'], '["linkedin"]', 42]) {
            const { result } = await run({ ...BASE, PlatformMetadata: bad });
            expect(result.Success).toBe(false);
            expect(result.Message).toMatch(/keyed by service name/);
        }
    });

    it('sends the same metadata to each channel of a multi-channel post', async () => {
        const metadata = { linkedin: { annotations: [] } };
        const { action } = await run({ ...BASE, ChannelIDs: ['chan-1', 'chan-2'], PlatformMetadata: metadata });
        expect(action.Calls).toHaveLength(2);
        expect(mutationInput(action, 0).metadata).toEqual(metadata);
        expect(mutationInput(action, 1).metadata).toEqual(metadata);
    });

    it('advertises PlatformMetadata as an input param', () => {
        const names = new TestCreatePostAction().Params.map(p => p.Name);
        expect(names).toContain('PlatformMetadata');
    });
});

// ---------------------------------------------------------------------------
// Asset input shape
// ---------------------------------------------------------------------------

describe('Buffer assets — the AssetInput array shape', () => {
    it('sends one array entry per image, each naming its kind', async () => {
        // Buffer moved createPost to `[AssetInput!]` on 2026-05-25 and rejects the
        // older { images: [...] } object outright, so the shape is the whole point.
        const { action } = await run({ ...BASE, ImageURLs: ['https://example.org/a.png', 'https://example.org/b.png'] });
        expect(mutationInput(action).assets).toEqual([
            { image: { url: 'https://example.org/a.png' } },
            { image: { url: 'https://example.org/b.png' } },
        ]);
    });

    it('names videos and links by their own kinds', async () => {
        const { action } = await run({
            ...BASE,
            VideoURLs: ['https://example.org/v.mp4'],
            MediaLink: 'https://example.org/article',
            MediaDescription: 'An article',
        });
        expect(mutationInput(action).assets).toEqual([
            { video: { url: 'https://example.org/v.mp4' } },
            { link: { url: 'https://example.org/article', description: 'An article' } },
        ]);
    });

    it('keeps images, then videos, then the link in one flat array', async () => {
        const { action } = await run({
            ...BASE,
            ImageURLs: ['https://example.org/a.png'],
            VideoURLs: ['https://example.org/v.mp4'],
            MediaLink: 'https://example.org/article',
        });
        expect(mutationInput(action).assets).toEqual([
            { image: { url: 'https://example.org/a.png' } },
            { video: { url: 'https://example.org/v.mp4' } },
            { link: { url: 'https://example.org/article', description: undefined } },
        ]);
    });

    it('sends no assets when there is no media', async () => {
        const { action } = await run(BASE);
        expect(mutationInput(action).assets).toBeUndefined();
    });

    it('skips an empty URL rather than sending an asset with no url', async () => {
        const { action } = await run({ ...BASE, ImageURLs: ['', 'https://example.org/a.png'] });
        expect(mutationInput(action).assets).toEqual([{ image: { url: 'https://example.org/a.png' } }]);
    });
});

// ---------------------------------------------------------------------------
// The two together — the employee-mention publish this exists for
// ---------------------------------------------------------------------------

describe('Buffer create post — publishing as an employee with a mention', () => {
    it('sends the employee token and the LinkedIn annotations in one call', async () => {
        credentialRow({ accessToken: 'employee-personal-token' });
        const annotations = [{ entity: 'urn:li:organization:42', start: 6, length: 9 }];
        const { result, action } = await run({
            CompanyIntegrationID: 'ci-1',
            CredentialID: 'cred-1',
            ChannelIDs: ['chan-1'],
            Content: 'Thanks @Acme Corp for hosting',
            ImageURLs: ['https://example.org/card.png'],
            PlatformMetadata: { linkedin: { annotations } },
        });

        expect(result.Success).toBe(true);
        expect(action.Calls[0].token).toBe('employee-personal-token');
        expect(mutationInput(action)).toMatchObject({
            channelId: 'chan-1',
            text: 'Thanks @Acme Corp for hosting',
            mode: 'addToQueue',
            metadata: { linkedin: { annotations } },
        });
    });

    it('reports a mutation failure without claiming a post was made', async () => {
        credentialRow({ accessToken: 'employee-personal-token' });
        const { result } = await run(
            { ...BASE, CredentialID: 'cred-1' },
            a => { a.FailWith = new Error('channel is disconnected'); },
        );
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('CREATE_FAILED');
        expect(result.Message).toMatch(/channel is disconnected/);
    });
});
