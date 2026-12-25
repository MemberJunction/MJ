import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AppContext } from '../types.js';
import type { DeleteOptionsInput } from '../generic/DeleteOptionsInput.js';

const h = vi.hoisted(() => ({
    getReadWriteProvider: vi.fn(),
    runView: vi.fn(),
    sanitizeFromWire: vi.fn((opts: DeleteOptionsInput) => opts),
    beforeDelete: vi.fn(async () => true),
    afterDelete: vi.fn(async () => undefined),
    getUserFromPayload: vi.fn(),
}));

vi.mock('@memberjunction/server', () => {
    const noop = () => () => undefined;
    return {
        AppContext: class {},
        Arg: noop,
        Ctx: noop,
        DeleteOptionsInput: { SanitizeFromWire: h.sanitizeFromWire },
        Int: class {},
        Mutation: noop,
    };
});

vi.mock('../generated/generated.js', () => ({
    MJFileCategory_: class {},
    MJFileCategoryResolver: class {
        public BeforeDelete = h.beforeDelete;
        public AfterDelete = h.afterDelete;
        public GetUserFromPayload = h.getUserFromPayload;
    },
}));

vi.mock('../util.js', () => ({
    GetReadWriteProvider: h.getReadWriteProvider,
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        RunView: class {
            public RunView = h.runView;
        },
    };
});

import { FileCategoryResolver } from '../resolvers/FileCategoryResolver.js';

function createProviderMocks() {
    const fileEntityCheck = vi.fn();
    const categoryEntityCheck = vi.fn();
    const categoryLoad = vi.fn(async () => true);
    const categoryDelete = vi.fn(async () => true);
    const fileLoad = vi.fn(async () => true);
    const fileSave = vi.fn(async () => true);
    const beginTransaction = vi.fn(async () => undefined);
    const commitTransaction = vi.fn(async () => undefined);
    const rollbackTransaction = vi.fn(async () => undefined);

    const fileCategoryObj = {
        ID: "cat-1'quote",
        ParentID: 'parent-cat-1',
        CheckPermissions: categoryEntityCheck,
        Load: categoryLoad,
        GetAll: () => ({ ID: "cat-1'quote", ParentID: 'parent-cat-1', Name: 'Docs' }),
        Delete: categoryDelete,
        LatestResult: { CompleteMessage: 'delete failed' },
    };

    const fileObj = {
        CategoryID: "cat-1'quote",
        CheckPermissions: fileEntityCheck,
        Load: fileLoad,
        Save: fileSave,
        LatestResult: { CompleteMessage: 'save failed' },
    };

    const provider = {
        GetEntityObject: vi.fn(async (name: string) => (name === 'MJ: Files' ? fileObj : fileCategoryObj)),
        BeginTransaction: beginTransaction,
        CommitTransaction: commitTransaction,
        RollbackTransaction: rollbackTransaction,
    };

    return {
        provider,
        fileObj,
        fileCategoryObj,
        categoryLoad,
        categoryDelete,
        fileLoad,
        fileSave,
        beginTransaction,
        commitTransaction,
        rollbackTransaction,
    };
}

describe('FileCategoryResolver.DeleteFileCategory', () => {
    let resolver: FileCategoryResolver;
    let mocks: ReturnType<typeof createProviderMocks>;
    const ctx = { providers: [], userPayload: { email: 'alice@example.com', sessionId: 's1', userRecord: { ID: 'u1' } } } as unknown as AppContext;
    const opts = {} as DeleteOptionsInput;

    beforeEach(() => {
        resolver = new FileCategoryResolver();
        mocks = createProviderMocks();
        vi.clearAllMocks();
        h.getReadWriteProvider.mockReturnValue(mocks.provider);
        h.beforeDelete.mockResolvedValue(true);
        h.afterDelete.mockResolvedValue(undefined);
        h.getUserFromPayload.mockReturnValue({ ID: 'u1' });
        h.runView.mockResolvedValue({ Success: true, Results: [{ ID: 'file-1' }] });
    });

    it('throws when caller is unauthenticated', async () => {
        h.getUserFromPayload.mockReturnValue(undefined);
        await expect(resolver.DeleteFileCategory('cat-1', opts, ctx)).rejects.toThrow('User is not authenticated');
        expect(mocks.beginTransaction).not.toHaveBeenCalled();
    });

    it('returns null when BeforeDelete refuses or category does not exist', async () => {
        h.beforeDelete.mockResolvedValueOnce(false);
        await expect(resolver.DeleteFileCategory('cat-1', opts, ctx)).resolves.toBeNull();

        mocks.categoryLoad.mockResolvedValueOnce(false);
        await expect(resolver.DeleteFileCategory('cat-missing', opts, ctx)).resolves.toBeNull();
        expect(mocks.beginTransaction).not.toHaveBeenCalled();
    });

    it('escapes SQL string literal, reassigns files, deletes category, and commits', async () => {
        const result = await resolver.DeleteFileCategory("cat-1'quote", opts, ctx);

        expect(h.sanitizeFromWire).toHaveBeenCalledWith(opts, 'MJ: File Categories', 'alice@example.com');
        expect(h.runView).toHaveBeenCalledWith(
            expect.objectContaining({ ExtraFilter: "CategoryID='cat-1''quote'" }),
            { ID: 'u1' }
        );
        expect(mocks.fileObj.CategoryID).toBe('parent-cat-1');
        expect(mocks.fileSave).toHaveBeenCalledTimes(1);
        expect(mocks.categoryDelete).toHaveBeenCalledTimes(1);
        expect(mocks.commitTransaction).toHaveBeenCalledTimes(1);
        expect(mocks.rollbackTransaction).not.toHaveBeenCalled();
        expect(h.afterDelete).toHaveBeenCalledTimes(1);
        expect(result).toEqual({ ID: "cat-1'quote", ParentID: 'parent-cat-1', Name: 'Docs' });
    });

    it('rolls back when RunView, Save, or Delete fails', async () => {
        h.runView.mockResolvedValueOnce({ Success: false, ErrorMessage: 'query error', Results: [] });
        await expect(resolver.DeleteFileCategory('cat-1', opts, ctx)).rejects.toThrow('query error');
        expect(mocks.rollbackTransaction).toHaveBeenCalledTimes(1);

        mocks.rollbackTransaction.mockClear();
        mocks.fileSave.mockResolvedValueOnce(false);
        await expect(resolver.DeleteFileCategory('cat-1', opts, ctx)).rejects.toThrow('save failed');
        expect(mocks.rollbackTransaction).toHaveBeenCalledTimes(1);

        mocks.rollbackTransaction.mockClear();
        mocks.categoryDelete.mockResolvedValueOnce(false);
        await expect(resolver.DeleteFileCategory('cat-1', opts, ctx)).rejects.toThrow('delete failed');
        expect(mocks.rollbackTransaction).toHaveBeenCalledTimes(1);
    });
});
