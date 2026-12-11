import { describe, it, expect, vi, beforeEach } from 'vitest';

const { shared, calls, setHandler, mockGraphApi, mockInitWithMiddleware } = await vi.hoisted(async () => {
    const shared = await import('./graph-mocks');
    const calls: Array<{ path: string; method: string; body?: unknown }> = [];
    let handler: (path: string, method: string, body?: unknown) => Promise<unknown> = async () => ({ value: [] });
    const setHandler = (fn: (path: string, method: string, body?: unknown) => Promise<unknown>) => {
        handler = fn;
    };

    const mockGraphApi = vi.fn().mockImplementation((path: string) => {
        const chain = {
            header: () => chain,
            query: () => chain,
            orderby: () => chain,
            filter: () => chain,
            expand: () => chain,
            select: () => chain,
            search: () => chain,
            top: () => chain,
            get: async () => {
                calls.push({ path, method: 'GET' });
                return handler(path, 'GET');
            },
            post: async (body?: unknown) => {
                calls.push({ path, method: 'POST', body });
                return handler(path, 'POST', body);
            },
            patch: async (body?: unknown) => {
                calls.push({ path, method: 'PATCH', body });
                return handler(path, 'PATCH', body);
            },
            update: async (body?: unknown) => {
                calls.push({ path, method: 'PATCH', body });
                return handler(path, 'PATCH', body);
            },
            delete: async () => {
                calls.push({ path, method: 'DELETE' });
                return handler(path, 'DELETE');
            },
        };
        return chain;
    });

    const mockInitWithMiddleware = vi.fn().mockReturnValue({ api: mockGraphApi });
    return { shared, calls, setHandler, mockGraphApi, mockInitWithMiddleware };
});

vi.mock('@memberjunction/communication-types', async () => ({
    ...shared.communicationTypesMock(),
    CombineFilterClauses: (clauses: (string | null | undefined)[], op: string) =>
        clauses.filter((c): c is string => Boolean(c && c.trim())).join(op),
    ...(await vi.importActual<{
        CalendarTargetError: (operation: string, target: { Identifier: string } | null | undefined) => string | null;
        CalendarWallClock: (when: Date, timeZone: string) => string;
    }>('../../../../base-types/src/Calendar')),
}));
vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});
vi.mock('@memberjunction/core', () => ({ LogError: vi.fn(), LogStatus: vi.fn() }));
vi.mock('env-var', () => shared.envVarMock());
vi.mock('@microsoft/microsoft-graph-client', () => ({
    Client: { initWithMiddleware: mockInitWithMiddleware },
}));
vi.mock('@azure/identity', () => ({ ClientSecretCredential: vi.fn() }));
vi.mock('@microsoft/microsoft-graph-client/authProviders/azureTokenCredentials/index.js', () => ({
    TokenCredentialAuthenticationProvider: vi.fn().mockImplementation(function () {
        return {};
    }),
}));

import { MSGraphProvider } from '../MSGraphProvider';

describe('MSGraphProvider — CreateFolder, Batch Organization & Structured Errors', () => {
    let provider: MSGraphProvider;
    const delegatedCreds = {
        delegatedAccessToken: 'tok-user',
        useDelegatedMeEndpoint: true,
        disableEnvironmentFallback: true,
    };

    beforeEach(() => {
        calls.length = 0;
        mockGraphApi.mockClear();
        provider = new MSGraphProvider();
    });

    it('declares CreateFolder in getSupportedOperations()', () => {
        expect(provider.getSupportedOperations()).toContain('CreateFolder');
    });

    it('CreateFolder returns AlreadyExisted=true when IfNotExists=true finds an existing folder', async () => {
        setHandler(async (path, method) => {
            if (method === 'GET' && path.endsWith('/mailFolders')) {
                return { value: [{ id: 'fld-low', displayName: 'Low Priority' }] };
            }
            throw new Error(`Unexpected call ${method} ${path}`);
        });

        const res = await provider.CreateFolder({ FolderName: 'low priority', IfNotExists: true }, delegatedCreds);
        expect(res.Success).toBe(true);
        expect(res.AlreadyExisted).toBe(true);
        expect(res.Folder?.ID).toBe('fld-low');
        expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    });

    it('CreateFolder creates a new folder under /me/mailFolders and supports nested childFolders', async () => {
        setHandler(async (path, method, body) => {
            if (method === 'GET') {
                return { value: [] };
            }
            if (method === 'POST' && path.endsWith('/mailFolders/parent-1/childFolders')) {
                return { id: 'fld-child', displayName: (body as { displayName: string }).displayName, parentFolderId: 'parent-1' };
            }
            throw new Error(`Unexpected call ${method} ${path}`);
        });

        const res = await provider.CreateFolder(
            { FolderName: 'Newsletters', ParentFolderID: 'parent-1', IfNotExists: true },
            delegatedCreds
        );
        expect(res.Success).toBe(true);
        expect(res.AlreadyExisted).toBe(false);
        expect(res.Folder?.ID).toBe('fld-child');
        expect(res.Folder?.ParentFolderID).toBe('parent-1');
    });

    it('MoveMessage supports batch MessageIDs[] with DestinationFolderName and CreateFolderIfMissing=true', async () => {
        const folders: Array<{ id: string; displayName: string }> = [{ id: 'fld-inbox', displayName: 'Inbox' }];
        setHandler(async (path, method, body) => {
            if (method === 'GET' && path.endsWith('/mailFolders')) {
                return { value: folders };
            }
            if (method === 'POST' && path.endsWith('/mailFolders')) {
                const created = { id: 'fld-new', displayName: (body as { displayName: string }).displayName };
                folders.push(created);
                return created;
            }
            if (method === 'POST' && path.endsWith('/move')) {
                return { id: 'moved-id' };
            }
            throw new Error(`Unexpected ${method} ${path}`);
        });

        const res = await provider.MoveMessage(
            {
                MessageIDs: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'],
                DestinationFolderName: 'Low Priority',
                CreateFolderIfMissing: true,
            },
            delegatedCreds
        );

        expect(res.Success).toBe(true);
        expect(res.MovedCount).toBe(6);
        expect(res.DestinationFolder?.ID).toBe('fld-new');
        expect(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/move'))).toHaveLength(6);
    });

    it('MoveMessage returns FOLDER_NOT_FOUND StructuredError when DestinationFolderName is missing and CreateFolderIfMissing is false', async () => {
        setHandler(async () => ({ value: [{ id: 'fld-inbox', displayName: 'Inbox' }] }));

        const res = await provider.MoveMessage(
            { MessageID: 'm1', DestinationFolderName: 'Nonexistent', CreateFolderIfMissing: false },
            delegatedCreds
        );
        expect(res.Success).toBe(false);
        expect(res.StructuredError?.Code).toBe('FOLDER_NOT_FOUND');
    });

    it('normalizes MS Graph 403 ErrorAccessDenied into INSUFFICIENT_PROVIDER_SCOPES StructuredError', async () => {
        setHandler(async () => {
            const err = Object.assign(new Error('Access is denied.'), {
                statusCode: 403,
                code: 'ErrorAccessDenied',
            });
            throw err;
        });

        const res = await provider.CreateFolder({ FolderName: 'Triage', IfNotExists: false }, delegatedCreds);
        expect(res.Success).toBe(false);
        expect(res.StructuredError?.Code).toBe('INSUFFICIENT_PROVIDER_SCOPES');
        expect(res.StructuredError?.MissingScopes).toEqual(['Mail.ReadWrite']);
        expect(res.StructuredError?.RemediationKind).toBe('oauth_incremental_consent');
        expect(res.ErrorInfo?.Code).toBe('INSUFFICIENT_PROVIDER_SCOPES');
    });

    it('normalizes MS Graph 401 InvalidAuthenticationToken on CreateCalendarEvent into TOKEN_EXPIRED_REAUTH_REQUIRED', async () => {
        setHandler(async () => {
            const err = Object.assign(new Error('CompactToken parsing failed'), {
                statusCode: 401,
                code: 'InvalidAuthenticationToken',
            });
            throw err;
        });

        const res = await provider.CreateCalendarEvent(
            {
                Identifier: 'me',
                Subject: 'Sync',
                StartTime: new Date('2026-12-08T10:00:00Z'),
                EndTime: new Date('2026-12-08T10:30:00Z'),
            },
            delegatedCreds
        );
        expect(res.Success).toBe(false);
        expect(res.StructuredError?.Code).toBe('TOKEN_EXPIRED_REAUTH_REQUIRED');
        expect(res.StructuredError?.RemediationKind).toBe('reauthenticate_account');
    });

    it('ListFolders paginates across @odata.nextLink pages so mailboxes with >10 folders resolve all folders', async () => {
        const nextUrl = 'https://graph.microsoft.com/v1.0/me/mailFolders?$top=100&$skip=100';
        setHandler(async (path, method) => {
            if (method === 'GET' && path.endsWith('/mailFolders')) {
                return {
                    value: [{ id: 'fld-1', displayName: 'Inbox' }],
                    '@odata.nextLink': nextUrl,
                };
            }
            if (method === 'GET' && path === nextUrl) {
                return {
                    value: [{ id: 'fld-11', displayName: 'Low Priority' }],
                };
            }
            throw new Error(`Unexpected call ${method} ${path}`);
        });

        const res = await provider.ListFolders({}, delegatedCreds);
        expect(res.Success).toBe(true);
        expect(res.Folders?.map((f) => f.Name)).toEqual(['Inbox', 'Low Priority']);
        expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
    });

    it('DeleteMessage fails closed and NEVER calls .delete() when PermanentDelete is false and Deleted Items folder cannot be resolved', async () => {
        setHandler(async (path, method) => {
            if (method === 'GET' && path.includes('/mailFolders/deleteditems')) {
                throw new Error('Folder not found');
            }
            if (method === 'GET' && path.endsWith('/mailFolders')) {
                return { value: [] };
            }
            throw new Error(`Unexpected call ${method} ${path}`);
        });

        const singleRes = await provider.DeleteMessage({ MessageID: 'm-1', PermanentDelete: false }, delegatedCreds);
        expect(singleRes.Success).toBe(false);
        expect(singleRes.DeletedCount).toBe(0);
        expect(singleRes.StructuredError?.Code).toBe('FOLDER_NOT_FOUND');
        expect(singleRes.ErrorMessage).toContain('refusing permanent delete');
        expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);

        const batchRes = await provider.DeleteMessage(
            { MessageIDs: ['m-1', 'm-2'], PermanentDelete: false },
            delegatedCreds
        );
        expect(batchRes.Success).toBe(false);
        expect(batchRes.DeletedCount).toBe(0);
        expect(batchRes.StructuredError?.Code).toBe('FOLDER_NOT_FOUND');
        expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
    });
});
