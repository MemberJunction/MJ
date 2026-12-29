import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AppContext } from '../types.js';

const h = vi.hoisted(() => ({
    createLabel: vi.fn(),
    getUserFromPayload: vi.fn(),
    publishStatusUpdate: vi.fn(),
    logError: vi.fn(),
    logStatus: vi.fn(),
}));

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop,
        Mutation: noop,
        Arg: noop,
        Ctx: noop,
        PubSub: noop,
        PubSubEngine: class {},
        ObjectType: noop,
        InputType: noop,
        Field: noop,
        Int: class {},
    };
});

vi.mock('../generic/KeyValuePairInput.js', () => ({
    KeyValuePairInput: class {},
}));

vi.mock('../generic/ResolverBase.js', () => ({
    ResolverBase: class {
        public GetUserFromPayload = h.getUserFromPayload;
        public PublishStatusUpdate = h.publishStatusUpdate;
    },
}));

vi.mock('@memberjunction/version-history', () => ({
    VersionHistoryEngine: class {
        public CreateLabel = h.createLabel;
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return { ...actual, LogError: h.logError, LogStatus: h.logStatus };
});

import { VersionHistoryResolver } from '../resolvers/VersionHistoryResolver.js';

describe('VersionHistoryResolver', () => {
    let resolver: VersionHistoryResolver;

    beforeEach(() => {
        resolver = new VersionHistoryResolver();
        vi.clearAllMocks();
        h.getUserFromPayload.mockReturnValue({ ID: 'user-1', Email: 'u@example.com' });
        h.createLabel.mockResolvedValue({
            Label: { ID: 'lbl-1', Name: 'Release 1' },
            CaptureResult: {
                Success: true,
                ItemsCaptured: 3,
                SyntheticSnapshotsCreated: 1,
                Errors: [{ EntityName: 'MJ: Users', RecordID: 'u2', ErrorMessage: 'warn' }],
            },
        });
    });

    it('fails closed when user context cannot be determined', async () => {
        h.getUserFromPayload.mockReturnValue(undefined);
        const res = await resolver.CreateVersionLabel(
            { Name: 'Label' },
            'sess-1',
            {} as never,
            undefined as unknown as AppContext
        );
        expect(res).toEqual({ Success: false, Error: 'Unable to determine user context.' });
        expect(h.createLabel).not.toHaveBeenCalled();
    });

    it('creates a label with CompositeKey and publishes progress updates scoped to userPayload', async () => {
        const pubSub = {};
        const ctx = { userPayload: { sessionId: 'ctx-sess', email: 'u@example.com', userRecord: { ID: 'user-1' } } } as unknown as AppContext;

        const res = await resolver.CreateVersionLabel(
            { Name: 'Release 1', Scope: 'Record', RecordKeys: [{ Key: 'ID', Value: 'abc-123' }] },
            undefined as unknown as string,
            pubSub as never,
            ctx
        );

        expect(res).toEqual({
            Success: true,
            LabelID: 'lbl-1',
            LabelName: 'Release 1',
            ItemsCaptured: 3,
            SyntheticSnapshotsCreated: 1,
            CaptureErrors: [{ EntityName: 'MJ: Users', RecordID: 'u2', ErrorMessage: 'warn' }],
        });

        const [params, user] = h.createLabel.mock.calls[0];
        expect(user).toEqual({ ID: 'user-1', Email: 'u@example.com' });
        expect(params.RecordKey.KeyValuePairs).toEqual([{ FieldName: 'ID', Value: 'abc-123' }]);

        params.OnProgress({ Step: 'capture', Percent: 50 });
        expect(h.publishStatusUpdate).toHaveBeenCalledWith(
            pubSub,
            'ctx-sess',
            expect.stringContaining('CreateLabelProgress'),
            ctx.userPayload
        );
    });

    it('catches engine errors and returns Success: false', async () => {
        h.createLabel.mockRejectedValueOnce(new Error('DB write error'));
        const res = await resolver.CreateVersionLabel(
            { Name: 'Broken' },
            'sess-1',
            {} as never,
            { userPayload: { sessionId: 'sess-1' } } as unknown as AppContext
        );
        expect(res).toEqual({ Success: false, Error: 'DB write error' });
        expect(h.logError).toHaveBeenCalled();
    });
});
