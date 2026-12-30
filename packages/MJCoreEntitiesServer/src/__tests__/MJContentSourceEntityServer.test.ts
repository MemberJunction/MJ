import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseEntity, ServerOperationScopeManager, UserInfo, ValidationResult, type IMetadataProvider } from '@memberjunction/core';
import { GraphPermissionProvider } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import {
    CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE,
    CONTENT_SOURCE_AUTHORITY_CONFIG_DENIED_MESSAGE,
    MJContentSourceEntityServer,
    ValidateContentSourceGraphOverlayConfig,
} from '../custom/MJContentSourceEntityServer.server';
import {
    CONTENT_SOURCE_TYPE_GRAPH_OVERLAY_ERROR,
    MJContentSourceTypeEntityServer,
    ValidateContentSourceTypeGraphOverlayConfig,
} from '../custom/MJContentSourceTypeEntityServer.server';

const GRAPH_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const GRAPH_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

function runEntityValidate<T extends MJContentSourceEntityServer | MJContentSourceTypeEntityServer>(
    ctor: new () => T,
    state: { IsSaved: boolean; GraphID?: string | null; Configuration: string | null; DirtyFields?: ReadonlySet<string> },
): ValidationResult {
    const entity = Object.create(ctor.prototype) as T;
    Object.defineProperties(entity, {
        IsSaved: { value: state.IsSaved, configurable: true },
        GraphID: { value: state.GraphID ?? null, configurable: true },
        Configuration: { value: state.Configuration, configurable: true },
        GetFieldByName: {
            value: (name: string) => ({ Dirty: state.DirtyFields?.has(name) ?? false }),
            configurable: true,
        },
    });
    const baseValidate = BaseEntity.prototype.Validate;
    BaseEntity.prototype.Validate = () => {
        const res = new ValidationResult();
        res.Success = true;
        return res;
    };
    try {
        return entity.Validate();
    } finally {
        BaseEntity.prototype.Validate = baseValidate;
    }
}

describe('MJContentSourceEntityServer (Finding 155)', () => {
    it('registers as the server entity subclass for MJ: Content Sources', () => {
        const regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseEntity, 'MJ: Content Sources');
        expect(regs.some((r) => r.SubClass === MJContentSourceEntityServer)).toBe(true);
    });

    it('accepts null/empty Configuration, disabled GraphOverlay, and enabled GraphOverlay with GraphID or TargetGraphs', () => {
        expect(ValidateContentSourceGraphOverlayConfig(null, null)).toEqual([]);
        expect(ValidateContentSourceGraphOverlayConfig(null, '')).toEqual([]);
        expect(ValidateContentSourceGraphOverlayConfig(null, JSON.stringify({ GraphOverlay: { Enabled: false } }))).toEqual([]);
        expect(ValidateContentSourceGraphOverlayConfig(GRAPH_A, JSON.stringify({ GraphOverlay: { Enabled: true } }))).toEqual([]);
        expect(
            ValidateContentSourceGraphOverlayConfig(
                null,
                JSON.stringify({ GraphOverlay: { Enabled: true, GraphID: GRAPH_A } }),
            ),
        ).toEqual([]);
        expect(
            ValidateContentSourceGraphOverlayConfig(
                null,
                JSON.stringify({ GraphOverlay: { Enabled: true, TargetGraphs: [{ GraphID: GRAPH_B }] } }),
            ),
        ).toEqual([]);
    });

    it('rejects GraphOverlay.Enabled: true when no target GraphID is configured anywhere', () => {
        const errors = ValidateContentSourceGraphOverlayConfig(null, JSON.stringify({ GraphOverlay: { Enabled: true } }));
        expect(errors).toHaveLength(1);
        expect(errors[0].Source).toBe('GraphID');
        expect(errors[0].Message).toContain('no target GraphID is configured');

        const emptyTargets = ValidateContentSourceGraphOverlayConfig(
            '   ',
            JSON.stringify({ GraphOverlay: { Enabled: true, TargetGraphs: [] } }),
        );
        expect(emptyTargets).toHaveLength(1);
        expect(emptyTargets[0].Source).toBe('GraphID');
    });

    it('rejects malformed JSON, string Enabled, legacy EnableGraphOverlay, Options.GraphOverlay, and malformed TargetGraphs with canonical migration hint', () => {
        const badJsonErr = ValidateContentSourceGraphOverlayConfig(GRAPH_A, '{not-valid-json')[0];
        expect(badJsonErr?.Source).toBe('Configuration');
        expect(badJsonErr?.Message).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);

        const strEnabledMsg = ValidateContentSourceGraphOverlayConfig(
            GRAPH_A,
            JSON.stringify({ GraphOverlay: { Enabled: 'true' } }),
        )[0]?.Message;
        expect(strEnabledMsg).toContain('must be a boolean');
        expect(strEnabledMsg).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);

        const legacyNestedMsg = ValidateContentSourceGraphOverlayConfig(
            GRAPH_A,
            JSON.stringify({ GraphOverlay: { EnableGraphOverlay: true } }),
        )[0]?.Message;
        expect(legacyNestedMsg).toContain('EnableGraphOverlay');
        expect(legacyNestedMsg).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);

        const legacyTopMsg = ValidateContentSourceGraphOverlayConfig(
            GRAPH_A,
            JSON.stringify({ EnableGraphOverlay: true }),
        )[0]?.Message;
        expect(legacyTopMsg).toContain('Top-level');
        expect(legacyTopMsg).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);

        const legacyOptionsMsg = ValidateContentSourceGraphOverlayConfig(
            GRAPH_A,
            JSON.stringify({ Options: { GraphOverlay: { Enabled: true } } }),
        )[0]?.Message;
        expect(legacyOptionsMsg).toContain('Options.GraphOverlay');
        expect(legacyOptionsMsg).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);

        const badTargetMsg = ValidateContentSourceGraphOverlayConfig(
            GRAPH_A,
            JSON.stringify({ GraphOverlay: { Enabled: true, TargetGraphs: [{ GraphID: '' }] } }),
        )[0]?.Message;
        expect(badTargetMsg).toContain('TargetGraphs[0]');
        expect(badTargetMsg).toContain('not read by Canon');
        expect(badTargetMsg).toContain(CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE);
    });

    it('allows unrelated edits on an existing row holding a legacy Configuration shape, while rejecting new or dirty legacy Configuration saves with "not read"', () => {
        const legacyConfig = JSON.stringify({ EnableGraphOverlay: true });

        // Existing saved row with untouched Configuration (e.g. renaming or updating URL) succeeds
        const unrelatedEdit = runEntityValidate(MJContentSourceEntityServer, {
            IsSaved: true,
            GraphID: GRAPH_A,
            Configuration: legacyConfig,
            DirtyFields: new Set(['Name', 'URL']),
        });
        expect(unrelatedEdit.Success).toBe(true);
        expect(unrelatedEdit.Errors).toHaveLength(0);

        // Existing saved row with dirty Configuration is rejected with plain "not read" notice
        const dirtyLegacyEdit = runEntityValidate(MJContentSourceEntityServer, {
            IsSaved: true,
            GraphID: GRAPH_A,
            Configuration: legacyConfig,
            DirtyFields: new Set(['Configuration']),
        });
        expect(dirtyLegacyEdit.Success).toBe(false);
        expect(dirtyLegacyEdit.Errors[0]?.Message).toContain('not read by Canon');

        // Brand-new row (IsSaved = false) with legacy Configuration is rejected with plain "not read" notice
        const newLegacyRow = runEntityValidate(MJContentSourceEntityServer, {
            IsSaved: false,
            GraphID: GRAPH_A,
            Configuration: legacyConfig,
            DirtyFields: new Set(),
        });
        expect(newLegacyRow.Success).toBe(false);
        expect(newLegacyRow.Errors[0]?.Message).toContain('not read by Canon');
    });
});

describe('MJContentSourceTypeEntityServer (Finding 155)', () => {
    it('registers as the server entity subclass for MJ: Content Source Types', () => {
        const regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseEntity, 'MJ: Content Source Types');
        expect(regs.some((r) => r.SubClass === MJContentSourceTypeEntityServer)).toBe(true);
    });

    it('accepts null/empty Configuration and non-GraphOverlay settings', () => {
        expect(ValidateContentSourceTypeGraphOverlayConfig(null)).toEqual([]);
        expect(ValidateContentSourceTypeGraphOverlayConfig('')).toEqual([]);
        expect(
            ValidateContentSourceTypeGraphOverlayConfig(JSON.stringify({ Crawler: { TimeoutMs: 5000 } })),
        ).toEqual([]);
    });

    it('rejects any GraphOverlay key (including Enabled: true, Enabled: false, or defaults) with clear migration message (never "cannot be enabled")', () => {
        for (const payload of [
            { GraphOverlay: { Enabled: true } },
            { GraphOverlay: { Enabled: false } },
            { GraphOverlay: { MaxCostPerRunUSD: 5.0 } },
            { GraphOverlay: { EnableGraphOverlay: true } },
        ]) {
            const errors = ValidateContentSourceTypeGraphOverlayConfig(JSON.stringify(payload));
            expect(errors).toHaveLength(1);
            expect(errors[0].Source).toBe('Configuration');
            expect(errors[0].Message).toBe(CONTENT_SOURCE_TYPE_GRAPH_OVERLAY_ERROR);
            expect(errors[0].Message).not.toContain('cannot be enabled');
        }

        const topLegacy = ValidateContentSourceTypeGraphOverlayConfig(JSON.stringify({ EnableGraphOverlay: true }));
        expect(topLegacy).toHaveLength(1);
        expect(topLegacy[0].Message).toContain('EnableGraphOverlay');
        expect(topLegacy[0].Message).toContain('not read by Canon');

        const optionsLegacy = ValidateContentSourceTypeGraphOverlayConfig(
            JSON.stringify({ Options: { GraphOverlay: { Enabled: true } } }),
        );
        expect(optionsLegacy).toHaveLength(1);
        expect(optionsLegacy[0].Message).toContain('Options.GraphOverlay');
        expect(optionsLegacy[0].Message).toContain('not read by Canon');

        const badJson = ValidateContentSourceTypeGraphOverlayConfig('{bad-json');
        expect(badJson).toHaveLength(1);
        expect(badJson[0].Message).toContain('valid JSON object');
    });

    it('allows unrelated edits on an existing ContentSourceType with legacy Configuration, while rejecting new or dirty legacy Configuration saves with "not read"', () => {
        const legacyTypeConfig = JSON.stringify({ GraphOverlay: { Enabled: true } });

        const unrelatedEdit = runEntityValidate(MJContentSourceTypeEntityServer, {
            IsSaved: true,
            Configuration: legacyTypeConfig,
            DirtyFields: new Set(['Name']),
        });
        expect(unrelatedEdit.Success).toBe(true);

        const dirtyEdit = runEntityValidate(MJContentSourceTypeEntityServer, {
            IsSaved: true,
            Configuration: legacyTypeConfig,
            DirtyFields: new Set(['Configuration']),
        });
        expect(dirtyEdit.Success).toBe(false);
        expect(dirtyEdit.Errors[0]?.Message).toContain('not read by Canon');

        const newRow = runEntityValidate(MJContentSourceTypeEntityServer, {
            IsSaved: false,
            Configuration: legacyTypeConfig,
            DirtyFields: new Set(),
        });
        expect(newRow.Success).toBe(false);
        expect(newRow.Errors[0]?.Message).toContain('not read by Canon');
    });
});

describe('MJContentSourceEntityServer — Finding 657 authority overlay guard', () => {
    const OWNER = new UserInfo(undefined, { ID: '11111111-1111-4657-8657-000000000001', Name: 'Owner', Email: 'owner@test.local', Type: 'Owner', IsActive: true, UserRoles: [] });
    const STEWARD = new UserInfo(undefined, { ID: '11111111-1111-4657-8657-000000000002', Name: 'Steward', Email: 'steward@test.local', Type: 'User', IsActive: true, UserRoles: [] });
    const ORDINARY = new UserInfo(undefined, { ID: '11111111-1111-4657-8657-000000000003', Name: 'Ordinary', Email: 'user@test.local', Type: 'User', IsActive: true, UserRoles: [] });
    const MOCK_PROVIDER = {
        ProviderType: 'Database',
        EntityByName: (name: string) =>
            name === 'MJ: Graph Permissions' || name === 'MJ: Graphs' ? { ID: `e-${name}`, Name: name } : undefined,
        RunView: async (params?: { EntityName?: string; ExtraFilter?: string }) => {
            if (params?.EntityName === 'MJ: Graphs') {
                const m = /ID\s*=\s*'([^']+)'/i.exec(params.ExtraFilter ?? '');
                const gid = m ? m[1] : GRAPH_A;
                return {
                    Success: true,
                    Results: [{ ID: gid, Name: 'Shared Graph', ScopeEntityID: null, ScopeRecordID: null, Status: 'Active' }],
                    RowCount: 1,
                    TotalRowCount: 1,
                };
            }
            return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
        },
    } as unknown as IMetadataProvider;

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function makeAuthorityEntity(opts: {
        IsSaved: boolean;
        GraphID?: string | null;
        Configuration: string | null;
        OldConfiguration?: string | null;
        DirtyFields?: ReadonlySet<string>;
        User: UserInfo;
    }): MJContentSourceEntityServer {
        const entity = Object.create(MJContentSourceEntityServer.prototype) as MJContentSourceEntityServer;
        const resultHistory: unknown[] = [];
        Object.defineProperties(entity, {
            IsSaved: { value: opts.IsSaved, configurable: true },
            GraphID: { value: opts.GraphID ?? GRAPH_A, configurable: true },
            Configuration: { value: opts.Configuration, configurable: true },
            ContextCurrentUser: { value: opts.User, configurable: true },
            ProviderToUse: { value: MOCK_PROVIDER, configurable: true },
            ResultHistory: { value: resultHistory, configurable: true },
            LatestResult: { get: () => resultHistory[resultHistory.length - 1], configurable: true },
            GetFieldByName: {
                value: (name: string) => ({
                    Dirty: opts.DirtyFields?.has(name) ?? false,
                    OldValue: name === 'Configuration' ? (opts.OldConfiguration ?? null) : null,
                }),
                configurable: true,
            },
        });
        vi.spyOn(BaseEntity.prototype, 'ValidateAsync').mockImplementation(async () => {
            const r = new ValidationResult();
            r.Success = true;
            return r;
        });
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        return entity;
    }

    it('refuses authority overlay writes outside direct human CRUD (bare call, RunAsServerWork, ReplayOnly, SkipAsyncValidation)', async () => {
        const authConfig = JSON.stringify({ GraphOverlay: { Enabled: true, GraphID: GRAPH_A, SourceTrustTier: 'Approved Canon' } });

        // 1. Bare call outside ClientCrudBoundary (even as Owner!) -> REFUSED
        const bare = makeAuthorityEntity({ IsSaved: false, Configuration: authConfig, User: OWNER });
        const bareVal = await bare.ValidateAsync();
        expect(bareVal.Success).toBe(false);
        expect(bareVal.Errors[0]?.Message).toBe(CONTENT_SOURCE_AUTHORITY_CONFIG_DENIED_MESSAGE);
        expect(await bare.Save({ ReplayOnly: true })).toBe(false);
        expect(await bare.Save({ SkipAsyncValidation: true })).toBe(false);

        // 2. Agent execution inside RunAsServerWork nested inside ClientCrudBoundary -> REFUSED
        const agentVal = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
            ServerOperationScopeManager.Instance.RunAsServerWork(() => bare.ValidateAsync()),
        );
        expect(agentVal.Success).toBe(false);
    });

    it('refuses non-approvers, allows direct Owner and per-graph Approve steward on authorized graphs only, and allows non-authority overlay edits', async () => {
        vi.spyOn(GraphPermissionProvider.prototype, 'CheckPermission').mockImplementation(
            async (user, _res, graphId, action) => ({
                Allowed: action === 'Admin' && user.ID === STEWARD.ID && graphId === GRAPH_A,
            }),
        );
        const authConfigA = JSON.stringify({
            GraphOverlay: {
                Enabled: true,
                GraphID: GRAPH_A,
                SourceTrustTier: 'Verified Active',
                SourceKind: 'ProcessDocumentation',
            },
        });
        const authConfigAB = JSON.stringify({
            GraphOverlay: {
                Enabled: true,
                TargetGraphs: [{ GraphID: GRAPH_A }, { GraphID: GRAPH_B }],
                SourceTrustTier: 'Approved Canon',
            },
        });
        const plainConfig = JSON.stringify({ GraphOverlay: { Enabled: true, GraphID: GRAPH_A } });

        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
            // Ordinary user setting authority key -> REFUSED
            const ordinaryAuth = makeAuthorityEntity({ IsSaved: false, Configuration: authConfigA, User: ORDINARY });
            expect((await ordinaryAuth.ValidateAsync()).Success).toBe(false);

            // Ordinary user updating non-authority GraphOverlay -> ALLOWED
            const ordinaryPlain = makeAuthorityEntity({ IsSaved: false, Configuration: plainConfig, User: ORDINARY });
            expect((await ordinaryPlain.ValidateAsync()).Success).toBe(true);

            // Direct Owner -> ALLOWED even on multi-graph or no-target-graph
            const ownerAuth = makeAuthorityEntity({ IsSaved: false, GraphID: null, Configuration: authConfigAB, User: OWNER });
            expect((await ownerAuth.ValidateAsync()).Success).toBe(true);

            // Per-graph Approve steward on GRAPH_A -> ALLOWED
            const stewardOk = makeAuthorityEntity({ IsSaved: false, Configuration: authConfigA, User: STEWARD });
            expect((await stewardOk.ValidateAsync()).Success).toBe(true);

            // Per-graph Approve steward targeting GRAPH_A + unauthorized GRAPH_B -> REFUSED
            const stewardPartial = makeAuthorityEntity({ IsSaved: false, GraphID: null, Configuration: authConfigAB, User: STEWARD });
            expect((await stewardPartial.ValidateAsync()).Success).toBe(false);

            // Existing row where authority key changes on update by non-approver -> REFUSED
            const ordinaryUpdate = makeAuthorityEntity({
                IsSaved: true,
                Configuration: authConfigA,
                OldConfiguration: plainConfig,
                DirtyFields: new Set(['Configuration']),
                User: ORDINARY,
            });
            expect((await ordinaryUpdate.ValidateAsync()).Success).toBe(false);

            // TargetGraphs entry carrying AuthorityTier by non-approver -> REFUSED; by authorized steward -> ALLOWED
            const targetGraphAuthConfig = JSON.stringify({
                GraphOverlay: {
                    Enabled: true,
                    TargetGraphs: [{ GraphID: GRAPH_A, AuthorityTier: 'Bylaws' }],
                },
            });
            const ordinaryTargetAuth = makeAuthorityEntity({ IsSaved: false, GraphID: null, Configuration: targetGraphAuthConfig, User: ORDINARY });
            expect((await ordinaryTargetAuth.ValidateAsync()).Success).toBe(false);
            const stewardTargetAuth = makeAuthorityEntity({ IsSaved: false, GraphID: null, Configuration: targetGraphAuthConfig, User: STEWARD });
            expect((await stewardTargetAuth.ValidateAsync()).Success).toBe(true);

            // Adding a non-authority TargetGraphs entry on a source with no authority keys -> ALLOWED
            const nonAuthTargetUpdate = makeAuthorityEntity({
                IsSaved: true,
                Configuration: JSON.stringify({ GraphOverlay: { Enabled: true, TargetGraphs: [{ GraphID: GRAPH_A }, { GraphID: GRAPH_B }] } }),
                OldConfiguration: plainConfig,
                DirtyFields: new Set(['Configuration']),
                User: ORDINARY,
            });
            expect((await nonAuthTargetUpdate.ValidateAsync()).Success).toBe(true);

            // Retargeting a source that ALREADY carries top-level authority keys onto an unauthorized graph -> REFUSED
            const retargetAuthUpdate = makeAuthorityEntity({
                IsSaved: true,
                Configuration: authConfigAB,
                OldConfiguration: JSON.stringify({ GraphOverlay: { Enabled: true, TargetGraphs: [{ GraphID: GRAPH_A }], SourceTrustTier: 'Approved Canon' } }),
                DirtyFields: new Set(['Configuration']),
                User: STEWARD,
            });
            expect((await retargetAuthUpdate.ValidateAsync()).Success).toBe(false);

            // Finding 681: DefaultAuthorityTier & DefaultAuthorityTierID aliases (top-level and inside TargetGraphs) are guarded too
            const defaultTierConfig = JSON.stringify({
                GraphOverlay: { Enabled: true, GraphID: GRAPH_A, DefaultAuthorityTier: 'Bylaws' },
            });
            const defaultTierIdTargetConfig = JSON.stringify({
                GraphOverlay: { Enabled: true, TargetGraphs: [{ GraphID: GRAPH_A, DefaultAuthorityTierID: '33333333-3333-4333-8333-333333333333' }] },
            });
            expect((await makeAuthorityEntity({ IsSaved: false, Configuration: defaultTierConfig, User: ORDINARY }).ValidateAsync()).Success).toBe(false);
            expect((await makeAuthorityEntity({ IsSaved: false, Configuration: defaultTierConfig, User: STEWARD }).ValidateAsync()).Success).toBe(true);
            expect((await makeAuthorityEntity({ IsSaved: false, GraphID: null, Configuration: defaultTierIdTargetConfig, User: ORDINARY }).ValidateAsync()).Success).toBe(false);
            expect((await makeAuthorityEntity({ IsSaved: false, GraphID: null, Configuration: defaultTierIdTargetConfig, User: STEWARD }).ValidateAsync()).Success).toBe(true);

            // Finding 682: Malformed Configuration JSON logs via LogError and fails closed (NEVER treated as "no authority keys")
            const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
            const badJsonEntity = makeAuthorityEntity({ IsSaved: false, Configuration: '{not-valid-json', User: ORDINARY });
            const badJsonVal = await badJsonEntity.ValidateAsync();
            expect(badJsonVal.Success).toBe(false);
            expect(badJsonVal.Errors[0]?.Message).toContain('invalid JSON');
            expect(await badJsonEntity.Save({ ReplayOnly: true })).toBe(false);
            expect(errSpy).toHaveBeenCalled();
            errSpy.mockRestore();
        });

        // Finding 685: Server/pipeline save (outside RunInClientCrudBoundary) updating a non-authority field (e.g., LastDiscoveredAt)
        // on an existing ContentSource carrying authority keys MUST be allowed!
        const pipelineTick = makeAuthorityEntity({
            IsSaved: true,
            Configuration: authConfigA,
            OldConfiguration: authConfigA,
            DirtyFields: new Set(['LastDiscoveredAt']),
            User: ORDINARY,
        });
        expect((await pipelineTick.ValidateAsync()).Success).toBe(true);
        // Pipeline save editing a non-authority GraphOverlay key (e.g., MaxCostPerRunUSD) without touching authority keys or TargetGraphs -> ALLOWED
        const pipelineNonAuthConfig = makeAuthorityEntity({
            IsSaved: true,
            Configuration: JSON.stringify({
                GraphOverlay: {
                    Enabled: true,
                    GraphID: GRAPH_A,
                    SourceTrustTier: 'Verified Active',
                    SourceKind: 'ProcessDocumentation',
                    MaxCostPerRunUSD: 2.5,
                },
            }),
            OldConfiguration: authConfigA,
            DirtyFields: new Set(['Configuration']),
            User: ORDINARY,
        });
        expect((await pipelineNonAuthConfig.ValidateAsync()).Success).toBe(true);
    });
});
