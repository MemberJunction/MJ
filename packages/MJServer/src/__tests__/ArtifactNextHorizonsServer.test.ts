import 'reflect-metadata';
import { OfficeArchiveRoundTripEngine } from '../operations/OfficeArchiveRoundTripEngine.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    DatabaseProviderBase,
    DispatchRemoteOperationInProcess,
    RunView,
    type IMetadataProvider,
    type IRunViewProvider,
    type RunViewParams,
    type RunViewResult,
    UserInfo,
} from '@memberjunction/core';
import {
    ARTIFACT_CREATE_GUEST_SHARE_LINK_KEY,
    ARTIFACT_EVALUATE_AI_FORMULA_KEY,
    ARTIFACT_LOG_COMPLIANCE_AUDIT_KEY,
    ARTIFACT_REVOKE_GUEST_SHARE_LINK_KEY,
    type ArtifactComplianceAuditInput,
    type ArtifactComplianceAuditOutput,
    type ArtifactEvaluateAiFormulaInput,
    type ArtifactEvaluateAiFormulaOutput,
    ArtifactMetadataEngine,
    ArtifactPermissionEngine,
    BuildBlockIdentityBinding,
    ComputeFrozenSnapshotHash,
    DocumentLiveBlockEngine,
    DocxOpenXmlAdapter,
    BuildSafeZipArchive,
    EncodeUtf8,
    ExtractSafeZipArchive,
    type CreateGuestShareLinkInput,
    type CreateGuestShareLinkOutput,
    type FrozenBlockSnapshot,
    MAX_AI_FORMULA_BATCH_CELLS,
    type RevokeGuestShareLinkInput,
    type RevokeGuestShareLinkOutput,
    SlideDeckEngine,
    SpreadsheetEngine,
    MJArtifactTypeEntity,
    type MJArtifactVersionEntity,
    type MJAuditLogEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { NormalizeUUID } from '@memberjunction/global';
import { ArtifactCollaborationServer } from '../collaboration/ArtifactCollaborationServer.js';
import {
    LoadArtifactComplianceAuditOperation,
    WriteArtifactComplianceAudit,
} from '../operations/ArtifactComplianceAuditHelper.js';
import {
    ArtifactEvaluateAiFormulaServerOperation,
    LoadArtifactEvaluateAiFormulaOperation,
} from '../operations/ArtifactEvaluateAiFormulaServerOperation.js';
import {
    CreateGuestShareLinkServerOperation,
    LoadArtifactGuestShareOperations,
    InspectFrozenGuestShareContent,
} from '../operations/ArtifactGuestShareServerOperations.js';
import { configInfo } from '../config.js';
import { MagicLinkKeyManager, MagicLinkService } from '../auth/magicLink/index.js';
import { PublicGuestShareResolver } from '../resolvers/PublicGuestShareResolver.js';
import { DocumentCollaborationResolver } from '../resolvers/DocumentCollaborationResolver.js';
import { RedisTicketReplayStore, RedisYjsRoomRelay } from '../collaboration/YjsRoomRelay.js';
import { RedisLocalStorageProvider } from '@memberjunction/redis-provider';
import type { AppContext } from '../types.js';

LoadArtifactComplianceAuditOperation();
LoadArtifactEvaluateAiFormulaOperation();
LoadArtifactGuestShareOperations();

vi.mock('../config.js', () => ({
    configInfo: {
        apiBasePath: '/',
        cors: { allowedOrigins: ['*'] },
        magicLink: {
            enabled: false,
            audience: 'mj-magic-link',
            restrictedRoleName: 'Magic Link Baseline',
            grantableRoleNames: [],
            inviteIssuerRoleNames: [],
            sessionTokenTtlHours: 8,
            defaultExpiresInHours: 72,
            explorerUrl: 'http://localhost:4200',
            artifactGuestSharing: {
                enabled: true,
                maxExpiresInHours: 720,
                maxUses: 100,
                applicationName: 'Chat',
                resourceTypeName: 'Artifacts',
            },
        },
    },
}));

vi.mock('../context.js', () => ({
    getUserPayload: vi.fn(async () => null),
}));

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    const decorators = [
        'Resolver',
        'Query',
        'Mutation',
        'Subscription',
        'Arg',
        'Args',
        'ArgsType',
        'Ctx',
        'Root',
        'Info',
        'Field',
        'FieldResolver',
        'ObjectType',
        'InputType',
        'InterfaceType',
        'Authorized',
        'UseMiddleware',
        'Extensions',
        'Directive',
        'PubSub',
    ];
    return {
        ...Object.fromEntries(decorators.map((name) => [name, noopDecorator])),
        Float: class {},
        Int: class {},
        ID: class {},
        PubSubEngine: class {},
        AuthorizationError: class AuthorizationError extends Error {},
        registerEnumType: () => undefined,
        createUnionType: () => class {},
    };
});

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const EDITOR_ID = '22222222-2222-4222-8222-222222222222';
const ARTIFACT_ID = '33333333-3333-4333-8333-333333333333';
const VERSION_ID = '44444444-4444-4444-8444-444444444444';
const ART_TYPE_ID = '55555555-5555-4555-8555-555555555555';

const OWNER_USER = { ID: OWNER_ID, Name: 'Owner User', Email: 'owner@example.com', IsActive: true } as UserInfo;
const EDITOR_USER = { ID: EDITOR_ID, Name: 'Editor User', Email: 'editor@example.com', IsActive: true } as UserInfo;

type MockScalar = string | number | boolean | Date | null | undefined;
type MockEntityRecord = Record<string, MockScalar>;
type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
interface JsonObject {
    [key: string]: JsonValue;
}

describe('MJServer Next Horizons Operations & Lock Enforcement', () => {
    const auditRows: MockEntityRecord[] = [];
    const versionsById = new Map<string, MockEntityRecord>();
    const workingStatesByArtId = new Map<string, MockEntityRecord>();
    const guestShareLinksById = new Map<string, MockEntityRecord>();
    const magicLinkInvitesById = new Map<string, MockEntityRecord>();
    let currentArtifactTypeId = ART_TYPE_ID;
    let resolvePermsSpy: ReturnType<typeof vi.spyOn> | null = null;
    let sysUserSpy: ReturnType<typeof vi.spyOn> | null = null;
    let artConfigSpy: ReturnType<typeof vi.spyOn> | null = null;
    let artTypesSpy: ReturnType<typeof vi.spyOn> | null = null;
    let usersListSpy: ReturnType<typeof vi.spyOn> | null = null;
    let currentProvider: DatabaseProviderBase & IMetadataProvider & IRunViewProvider;

    function createMockProvider(): DatabaseProviderBase & IMetadataProvider & IRunViewProvider {
        const makeEntityProxy = (entityName: string, initial?: MockEntityRecord): MJAuditLogEntity & MJArtifactVersionEntity => {
            const fields: MockEntityRecord = {
                ID:
                    entityName === 'MJ: Audit Logs'
                        ? `audit-${auditRows.length + 1}`
                        : entityName === 'MJ: Artifact Versions'
                          ? `ver-${versionsById.size + 1}`
                          : entityName === 'MJ: Artifact Guest Share Links'
                            ? `gsl-${guestShareLinksById.size + 1}`
                            : entityName === 'MJ: Magic Link Invites'
                              ? `77777777-7777-4777-8777-${String(magicLinkInvitesById.size + 1).padStart(12, '0')}`
                              : `ws-${workingStatesByArtId.size + 1}`,
                ...(initial ?? {}),
            };
            const base = Object.assign(Object.create(BaseEntity.prototype) as MJAuditLogEntity & MJArtifactVersionEntity, fields);
            return new Proxy(base, {
                get(target, prop) {
                    if (prop === 'NewRecord') return () => true;
                    if (prop === 'Load') {
                        return async (id?: string) => {
                            if (entityName === 'MJ: Artifact Guest Share Links' && id) {
                                const found = Array.from(guestShareLinksById.values()).find(
                                    (r) => String(r['ID'] ?? '').toLowerCase() === id.toLowerCase(),
                                );
                                if (!found) return false;
                                Object.assign(fields, found);
                                return true;
                            }
                            if (entityName === 'MJ: Magic Link Invites' && id) {
                                const found = Array.from(magicLinkInvitesById.values()).find(
                                    (r) => String(r['ID'] ?? '').toLowerCase() === id.toLowerCase(),
                                );
                                if (!found) return false;
                                Object.assign(fields, found);
                                return true;
                            }
                            return true;
                        };
                    }
                    if (prop === 'LoadFromData') {
                        return async (data: MockEntityRecord) => {
                            Object.assign(fields, data);
                            return true;
                        };
                    }
                    if (prop === 'Save') {
                        return async () => {
                            if (entityName === 'MJ: Audit Logs') {
                                auditRows.push({ ...fields });
                            } else if (entityName === 'MJ: Artifact Versions') {
                                versionsById.set(String(fields['ID']), { ...fields });
                            } else if (entityName === 'MJ: Artifact Working States') {
                                workingStatesByArtId.set(String(fields['ArtifactID'] ?? ''), { ...fields });
                            } else if (entityName === 'MJ: Artifact Guest Share Links') {
                                guestShareLinksById.set(String(fields['ID']), { ...fields });
                            } else if (entityName === 'MJ: Magic Link Invites') {
                                magicLinkInvitesById.set(String(fields['ID']), { ...fields });
                            }
                            return true;
                        };
                    }
                    if (prop === 'GetAll') return () => ({ ...fields });
                    if (typeof prop === 'string' && prop in fields) {
                        return fields[prop];
                    }
                    return Reflect.get(target, prop);
                },
                set(_target, prop, value) {
                    if (typeof prop === 'string') {
                        fields[prop] = value as MockScalar;
                    }
                    return true;
                },
            });
        };

        const runViewFn = async (params: RunViewParams): Promise<RunViewResult<MockEntityRecord>> => {
            if (params.EntityName === 'MJ: Magic Link Invites') {
                const filter = params.ExtraFilter ?? '';
                let rows = Array.from(magicLinkInvitesById.values());
                const idMatch = filter.match(/\bID='([^']+)'/i);
                if (idMatch) {
                    rows = rows.filter((r) => String(r['ID'] ?? '').toLowerCase() === idMatch[1].toLowerCase());
                }
                const hashMatch = filter.match(/TokenHash\s*=\s*'([^']+)'/i);
                if (hashMatch) {
                    rows = rows.filter((r) => String(r['TokenHash'] ?? '') === hashMatch[1]);
                }
                return { Success: true, Results: rows, TotalRowCount: rows.length };
            }
            if (params.EntityName === 'MJ: Resource Types') {
                return {
                    Success: true,
                    Results: [{ ID: '6BA617C4-0CBA-4C79-B037-456DF4B03D3D', Name: 'Artifacts' }],
                    TotalRowCount: 1,
                };
            }
            if (params.EntityName === 'MJ: Artifact Guest Share Links') {
                const filter = params.ExtraFilter ?? '';
                let rows = Array.from(guestShareLinksById.values());
                const inviteMatch = filter.match(/MagicLinkInviteID='([^']+)'/i);
                if (inviteMatch) {
                    rows = rows.filter(
                        (r) => String(r['MagicLinkInviteID'] ?? '').toLowerCase() === inviteMatch[1].toLowerCase(),
                    );
                }
                const idMatch = filter.match(/\bID='([^']+)'/i);
                if (idMatch) {
                    rows = rows.filter((r) => String(r['ID'] ?? '').toLowerCase() === idMatch[1].toLowerCase());
                }
                if (params.ResultType === 'entity_object') {
                    return {
                        Success: true,
                        Results: rows.map((r) => makeEntityProxy('MJ: Artifact Guest Share Links', r)),
                        TotalRowCount: rows.length,
                    };
                }
                return { Success: true, Results: rows, TotalRowCount: rows.length };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                const rows = Array.from(versionsById.values()).sort(
                    (a, b) => Number(b['VersionNumber'] ?? 0) - Number(a['VersionNumber'] ?? 0),
                );
                if (params.ResultType === 'entity_object') {
                    return {
                        Success: true,
                        Results: rows.map((r) => makeEntityProxy('MJ: Artifact Versions', r)),
                        TotalRowCount: rows.length,
                    };
                }
                return { Success: true, Results: rows, TotalRowCount: rows.length };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return {
                    Success: true,
                    Results: [{ ID: ARTIFACT_ID, Name: 'Board Pack', TypeID: currentArtifactTypeId, Type: 'Markdown Document' }],
                    TotalRowCount: 1,
                };
            }
            if (params.EntityName === 'MJ: Artifact Working States') {
                const existing = workingStatesByArtId.get(ARTIFACT_ID);
                return {
                    Success: true,
                    Results: existing ? [existing] : [],
                    TotalRowCount: existing ? 1 : 0,
                };
            }
            return { Success: true, Results: [], TotalRowCount: 0 };
        };

        const mock = Object.defineProperties(
            Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & IMetadataProvider & IRunViewProvider,
            {
                Entities: { value: [], enumerable: true, configurable: true },
                Roles: {
                    value: [{ ID: '611283EE-C8AB-4A2D-A378-53BEED1E0D89', Name: 'Magic Link Baseline' }],
                    enumerable: true,
                    configurable: true,
                },
                Applications: {
                    value: [{ ID: '88888888-8888-4888-8888-888888888888', Name: 'Chat' }],
                    enumerable: true,
                    configurable: true,
                },
                AuditLogTypes: {
                    value: [
                        { ID: 'alt-1', Name: 'Artifact Block Frozen' },
                        { ID: 'alt-2', Name: 'Artifact Guest Share Link' },
                        { ID: 'alt-3', Name: 'Artifact Connected Drive Sync' },
                        { ID: 'alt-4', Name: 'Artifact Exported' },
                        { ID: 'alt-5', Name: 'Artifact Permission Changed' },
                    ],
                    enumerable: true,
                    configurable: true,
                },
                EntityByName: {
                    value: (name: string) => ({ ID: `entity-${name}`, Name: name }),
                    enumerable: true,
                    configurable: true,
                },
                GetEntityObject: {
                    value: async (entityName: string) => makeEntityProxy(entityName),
                    enumerable: true,
                    configurable: true,
                },
                RunView: {
                    value: runViewFn,
                    enumerable: true,
                    configurable: true,
                },
                RunViews: {
                    value: async (paramsArray: RunViewParams[]) =>
                        Promise.all(paramsArray.map((p) => runViewFn(p))),
                    enumerable: true,
                    configurable: true,
                },
            },
        );

        const rvProxy = Object.assign(new RunView(), {
            RunView: runViewFn,
            RunViews: async (paramsArray: RunViewParams[]) =>
                Promise.all(paramsArray.map((p) => runViewFn(p))),
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(rvProxy);
        return mock;
    }

    beforeEach(async () => {
        auditRows.length = 0;
        versionsById.clear();
        workingStatesByArtId.clear();
        guestShareLinksById.clear();
        magicLinkInvitesById.clear();
        currentArtifactTypeId = ART_TYPE_ID;
        MagicLinkService.SetActiveInstance(null);
        MagicLinkKeyManager.Instance.Initialize();
        DocumentLiveBlockEngine.Instance.SetSigningSecret('unit-test-frozen-block-secret-32b!!');

        versionsById.set(VERSION_ID, {
            ID: VERSION_ID,
            ArtifactID: ARTIFACT_ID,
            VersionNumber: 1,
            Name: 'Frozen Board Pack',
            Content: '# Executive Summary\n\nFrozen figures verified.',
            Configuration: JSON.stringify({ previewSnapshot: { Kind: 'doc', Heading: 'Executive Summary', Excerpt: 'Frozen' } }),
        });

        sysUserSpy = vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(OWNER_USER);
        usersListSpy = vi.spyOn(UserCache.Instance, 'Users', 'get').mockReturnValue([OWNER_USER, EDITOR_USER]);
        artConfigSpy = vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue();
        const mockDocType = Object.defineProperties(
            Object.create(MJArtifactTypeEntity.prototype) as MJArtifactTypeEntity,
            {
                ID: { value: ART_TYPE_ID, enumerable: true },
                Name: { value: 'Markdown Document', enumerable: true },
                DriverClass: { value: 'MarkdownArtifactViewerPlugin', enumerable: true },
            },
        );
        const mockComponentType = Object.defineProperties(
            Object.create(MJArtifactTypeEntity.prototype) as MJArtifactTypeEntity,
            {
                ID: { value: '99999999-9999-4999-8999-999999999999', enumerable: true },
                Name: { value: 'Component', enumerable: true },
                DriverClass: { value: 'ComponentArtifactViewerPlugin', enumerable: true },
            },
        );
        artTypesSpy = vi
            .spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get')
            .mockReturnValue([mockDocType, mockComponentType]);
        resolvePermsSpy = vi
            .spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions')
            .mockImplementation(async (_p, _aid, u) => ({
                ArtifactID: ARTIFACT_ID,
                CanRead: true,
                CanEdit: true,
                CanDelete: u.ID === OWNER_ID,
                CanShare: u.ID === OWNER_ID,
                Source: u.ID === OWNER_ID ? 'Owner' : 'ArtifactPermission',
                Reason: 'mocked',
            }));

        currentProvider = createMockProvider();
        const server = ArtifactCollaborationServer.Instance;
        await server.Shutdown();
        Reflect.set(server, '_shuttingDown', false);
        server.SetMetadataProviderOverride(currentProvider);
    });

    afterEach(async () => {
        MagicLinkService.SetActiveInstance(null);
        DocumentLiveBlockEngine.Instance.SetSigningSecret(null);
        ArtifactEvaluateAiFormulaServerOperation.SetCompletionRunnerForTest(null);
        resolvePermsSpy?.mockRestore();
        sysUserSpy?.mockRestore();
        usersListSpy?.mockRestore();
        artConfigSpy?.mockRestore();
        artTypesSpy?.mockRestore();
        await ArtifactCollaborationServer.Instance.Shutdown();
        ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(null);
        vi.restoreAllMocks();
    });

    it.each(['md', 'docx', 'odt'] as const)('withholds unsigned rows from %s transfers', async TargetFormat => {
        const Content = DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective({
            BlockID: 'probe', Kind: 'SavedQuery', QueryName: 'Sales', Mode: 'Frozen',
            FrozenSnapshot: {
                FrozenAt: '2026-01-01', FrozenByUserID: OWNER_ID, FrozenByUserName: 'Owner',
                Columns: [{ Name: 'Margin', DisplayName: 'Margin' }], Rows: [{ Margin: 'PROBE_ONLY_41' }],
                TotalRowCount: 1, SecurityWarningAcknowledged: true,
            },
        });
        const result = await OfficeArchiveRoundTripEngine.Instance['generateExportBytes']({
            OriginalBytes: null, TypeName: 'Markdown Document', TargetFormat, FileName: 'transfer.' + TargetFormat,
            Title: 'Report', Author: 'Owner', Content, ExportMode: 'clean', Comments: [], Suggestions: [],
            IncludeHiddenSlides: false, ContextUser: OWNER_USER, Provider: currentProvider, HostArtifactID: ARTIFACT_ID,
        });
        const parts = TargetFormat === 'md' ? [result.Bytes] : [...ExtractSafeZipArchive(result.Bytes).values()];
        const text = parts.map(bytes => new TextDecoder().decode(bytes)).join('');
        expect(text).not.toContain('PROBE_ONLY_41');
        expect(text).toContain('Unverified frozen snapshot');
    });

    function transfer(Content: string, TargetFormat: 'md' | 'docx' | 'odt' | 'csv' | 'xlsx',
                      OriginalBytes: Uint8Array | null = null, review = '', Strict = false) {
        const metadata = { Author: 'Owner', Date: '2026-01-01', AnchorKey: 'para:0' };
        return OfficeArchiveRoundTripEngine.Instance['generateExportBytes']({
            Content, TargetFormat, OriginalBytes, Strict, TypeName: ['csv', 'xlsx'].includes(TargetFormat)
                ? 'Excel Spreadsheet' : 'Markdown Document',
            FileName: 'transfer.' + TargetFormat, Title: 'Report', Author: 'Owner', ExportMode: review ? 'markup' : 'clean',
            Suggestions: review ? [{ ...metadata, DeletedText: review, InsertedText: 'Safe' }] : [],
            Comments: review ? [{ ...metadata, CommentID: '1', BodyText: review }] : [],
            IncludeHiddenSlides: false, ContextUser: OWNER_USER, Provider: currentProvider, HostArtifactID: ARTIFACT_ID,
        });
    }

    it.each(['md', 'docx', 'odt'] as const)('redacts unterminated blocks in %s', async format => {
        const bad = ':::mj-block\nPRIVATE_HISTORY';
        await expect(transfer(bad, format, null, '', true)).rejects.toThrow(/malformed/i);
        const { Bytes } = await transfer(bad, format);
        const parts = format === 'md' ? [Bytes] : [...ExtractSafeZipArchive(Bytes).values()];
        const text = parts.map(part => new TextDecoder().decode(part)).join('');
        expect(text).toContain('withheld');
        expect(text).not.toContain('PRIVATE_HISTORY');
    });

    it.each(['docx', 'odt'] as const)('projects revisions and comments in fresh and patched %s', async format => {
        const source = await transfer('Safe', format);
        const history = ':::mj-block\n{"BlockID":"s","Kind":"SavedQuery","Mode":"Frozen","FrozenSnapshot":{"Rows":["PRIVATE_HISTORY"]}}\n:::';
        for (const original of [null, source.Bytes]) {
            await expect(transfer('Safe', format, original, history, true)).rejects.toThrow(/preflight/i);
            const { Bytes } = await transfer('Safe', format, original, history);
            const xml = [...ExtractSafeZipArchive(Bytes).values()].map(part => new TextDecoder().decode(part)).join('');
            expect(xml).not.toContain('PRIVATE_HISTORY');
            expect(xml).toContain('Unverified');
        }
    });

    it.each(['word/comments.xml', 'word/commentsExtended.xml', 'word/header1.xml', 'word/footer1.xml'])(
        'rejects archive pass-through for historical snapshots in %s', async path => {
            const docx = DocxOpenXmlAdapter.Instance.ExportToDocxBytes('Clean');
            const parts = ExtractSafeZipArchive(docx.Bytes);
            parts.set(path, EncodeUtf8('<w:t>Frozen</w:t><w:t>Snapshot PRIVATE_HISTORY</w:t>'));
            const original = BuildSafeZipArchive([...parts].map(([Name, Data]) => ({ Name, Data })));
            const { Bytes, Report } = await transfer('Clean', 'docx', original);
            expect(Report.UsedLosslessPatch).toBe(false);
            expect(ExtractSafeZipArchive(Bytes).has(path)).toBe(false);
        },
    );

    it('reports XLSX regeneration when a named formula and chart source change', async () => {
        const engine = SpreadsheetEngine.Instance;
        const book = engine.CreateEmptyWorkbook('Report');
        const sheet = book.Worksheets[0];
        for (const [address, Value] of Object.entries({ A1: 'Label', B1: 'Gross', C1: 'Net',
            A2: 'East', A3: 'West', B2: 20, B3: 10, C2: 7, C3: 4 })) {
            engine.SetCell(book, sheet.SheetID, address, { Value }, false);
        }
        sheet.Charts.push({ ChartID: 'sales', ChartType: 'bar', Title: 'Sales', SheetID: sheet.SheetID,
            PositionCell: 'E2', SourceRange: 'A1:C3', IncludedSeriesIndices: [1] });
        const original = (await transfer(engine.SerializeWorkbook(book), 'xlsx')).Bytes;
        sheet.Charts[0].IncludedSeriesIndices = [2];
        engine.SetNamedRange(book, { Name: 'NetTotal', Range: 'C2:C3', SheetID: sheet.SheetID }, false);
        engine.SetCell(book, sheet.SheetID, 'D2', { Formula: '=SUM(NetTotal)' }, false);
        const { Bytes, Report } = await transfer(engine.SerializeWorkbook(book), 'xlsx', original);
        expect(Report.UsedLosslessPatch).toBe(false);
        expect(Report.Warnings[0].Code).toBe('xlsx_regenerated');
        const parts = ExtractSafeZipArchive(Bytes);
        expect(new TextDecoder().decode(parts.get('xl/charts/chart1.xml'))).toContain('$C$2:$C$3');
        expect(new TextDecoder().decode(parts.get('xl/workbook.xml'))).toContain('NetTotal');
    });

    it.each(['B3', 'D1'])('reports XLSX regeneration for a literal chart after a value-only edit to %s', async address => {
        const engine = SpreadsheetEngine.Instance;
        const book = engine.CreateEmptyWorkbook('Report');
        const sheet = book.Worksheets[0];
        for (const [address, Value] of Object.entries({ A1: 'City', B1: 'Gross', A2: 'East', A3: 'West', B2: 12, B3: 66 })) {
            engine.SetCell(book, sheet.SheetID, address, { Value }, false);
        }
        sheet.Charts.push({ ChartID: 'sales', ChartType: 'bar', Title: 'Sales', SheetID: sheet.SheetID,
            PositionCell: 'E2', SourceRange: 'A1:B2,A3:B3', IncludedSeriesIndices: [1] });
        if (address === 'D1') {
            engine.SetCell(book, sheet.SheetID, 'D1', { Value: 66 }, false);
            engine.SetCell(book, sheet.SheetID, 'B3', { Formula: '=D1' }, false);
            await engine.EvaluateWorkbookIsolated(book);
        }
        const original = (await transfer(engine.SerializeWorkbook(book), 'xlsx')).Bytes;
        engine.SetCell(book, sheet.SheetID, address, { Value: 77 }, false);
        const { Bytes, Report } = await transfer(engine.SerializeWorkbook(book), 'xlsx', original);
        expect(Report.UsedLosslessPatch).toBe(false);
        expect(Report.Warnings[0]).toMatchObject({ Code: 'xlsx_regenerated', Message: expect.stringMatching(/chart data/i) });
        expect(new TextDecoder().decode(ExtractSafeZipArchive(Bytes).get('xl/charts/chart1.xml'))).toContain('<c:v>77</c:v>');
    });

    it.each([
        { Cells: { A1: 42 }, coordinate: 'A1' },
        { Cells: { foo: { RawValue: 42 } }, coordinate: 'foo' },
        { Cells: 'not-cells', coordinate: '' },
        { Cells: [], coordinate: '' },
        { Cells: null, coordinate: '' },
        { Cells: { B2: null }, coordinate: 'B2' },
        { Cells: { C3: [] }, coordinate: 'C3' },
        { Cells: { XFE1: { RawValue: 12 } }, coordinate: 'XFE1' },
    ])('rejects malformed CSV worksheet cells $Cells before normalization', async ({ Cells, coordinate }) => {
        const json = JSON.stringify({ Worksheets: [{ Name: 'Cover' }, { Name: 'Data', Cells }] });
        await expect(transfer(json, 'csv')).rejects.toThrow(new RegExp('Invalid workbook JSON.*Data.*Cells.*' + coordinate, 'i'));
    });

    it.each([
        { Cells: { A1: { RawValue: 42 }, a1: { RawValue: 43 } }, diagnostic: /duplicate.*A1/i },
        { Cells: { A1: { RawValue: 42 }, B1: { Address: 'A1', RawValue: 66 } }, diagnostic: /B1.*A1/ },
        { Cells: { A1: { RawValue: { amount: 42 } } }, diagnostic: /A1.*RawValue.*scalar/ },
        { Cells: { A1: { ComputedValue: [42] } }, diagnostic: /A1.*ComputedValue.*scalar/ },
        { Cells: { A1: { Value: 42 } }, diagnostic: /A1.*recognized/i },
        { Cells: { A1: { Formula: 42 } }, diagnostic: /A1.*Formula.*string/i },
    ])('refuses corrupt CSV cell data $Cells', async ({ Cells, diagnostic }) => {
        const json = JSON.stringify({ Worksheets: [{ Name: 'Data', Cells }] });
        await expect(transfer(json, 'csv')).rejects.toThrow(diagnostic);
    });

    it('rejects distinct keys resolving to the same stable worksheet cell in CSV', async () => {
        const Cells = { A1: { RawValue: 42 }, B1: { RowID: 'row', ColumnID: 'column', RawValue: 66 } };
        const sheet = { Name: 'Data', Rows: [{ RowID: 'row' }], Columns: [{ ColumnID: 'column' }], Cells };
        await expect(transfer(JSON.stringify({ Worksheets: [sheet] }), 'csv')).rejects.toThrow(/duplicate.*A1/i);
    });

    it('normalizes partial JSON for CSV and rejects invalid input explicitly', async () => {
        const partial = { Worksheets: [{ SheetID: 's', Name: 'Data', Cells: { A1: { RawValue: 'head' } } }] };
        expect(new TextDecoder().decode((await transfer(JSON.stringify(partial), 'csv')).Bytes)).toBe('head');
        for (const invalid of ['{broken', '{}', '{"Worksheets":[null]}']) {
            await expect(transfer(invalid, 'csv')).rejects.toThrow(/invalid workbook JSON/i);
        }
    });

    it('exports the active sheet through the same computed, escaped CSV path as the viewer', async () => {
        const engine = SpreadsheetEngine.Instance;
        const wb = engine.CreateEmptyWorkbook('Forecast', ['Cover', 'Data']);
        wb.ActiveSheetID = wb.Worksheets[1].SheetID;
        engine.SetCell(wb, wb.Worksheets[0].SheetID, 'A1', { Value: 'Cover' }, false);
        engine.SetCell(wb, wb.ActiveSheetID, 'A1', { Value: 'line one\nline two' }, false);
        engine.SetCell(wb, wb.ActiveSheetID, 'A2', { Value: 'quoted,"text"\rmore' }, false);
        engine.SetCell(wb, wb.ActiveSheetID, 'B1', { Formula: '=SUM(B2:B3)' }, false);
        engine.SetCell(wb, wb.ActiveSheetID, 'B2', { Value: 10 }, false);
        engine.SetCell(wb, wb.ActiveSheetID, 'B3', { Value: 25 }, false);
        const result = await OfficeArchiveRoundTripEngine.Instance['generateExportBytes']({
            OriginalBytes: null, TypeName: 'Excel Spreadsheet', TargetFormat: 'csv',
            FileName: 'forecast.csv', Title: wb.Title, Author: 'Owner', Content: engine.SerializeWorkbook(wb),
            ExportMode: 'clean', Comments: [], Suggestions: [], IncludeHiddenSlides: false,
            ContextUser: OWNER_USER, Provider: currentProvider, HostArtifactID: ARTIFACT_ID,
        });
        const csv = new TextDecoder().decode(result.Bytes);
        expect(csv).toBe('"line one\nline two",35\n"quoted,""text""\rmore",10\n,25');
        await engine.EvaluateWorkbookIsolated(wb);
        expect(csv).toBe(engine.ExportToCsv(wb, wb.ActiveSheetID, { SkipEvaluate: true }));
    });

    it('H03 projects the same signed snapshot in both PPTX paths', async () => {
        const e = SlideDeckEngine.Instance;
        const d = e.CreateDefaultDeck();
        d.Slides = [e.CreateSlide('TitleAndBody')];
        const original = e.ExportDeckToPptxBytes(d);

        const source = {
            Kind: 'SavedQuery',
            BlockID: 'b',
            QueryName: 'Sales',
        } as const;

        const snap = {
            FrozenAt: '2026-01-01T00:00:00Z',
            FrozenByUserID: OWNER_ID,
            FrozenByUserName: 'Owner',
            Columns: [{ Name: 'Data', DisplayName: 'Data' }],
            Rows: [{ Data: 'SALESDATA' }],
            TotalRowCount: 1,
            SecurityWarningAcknowledged: true,
            Binding: BuildBlockIdentityBinding(source, ARTIFACT_ID),
        };

        const r = d.Slides[0].Regions[0];
        r.Kind = 'mj-block';
        r.MarkdownContent = '';
        r.BlockSpec = {
            ...source,
            Mode: 'Frozen',
            FrozenSnapshot: {
                ...snap,
                SnapshotContentHash: ComputeFrozenSnapshotHash(snap),
            },
        };

        const read = async (OriginalBytes: Uint8Array | null) =>
            e.ImportDeckFromPptxBytes(
                (await OfficeArchiveRoundTripEngine.Instance['generateExportBytes']({
                    OriginalBytes,
                    TypeName: 'Presentation',
                    TargetFormat: 'pptx',
                    FileName: 'a.pptx',
                    Title: d.Title,
                    Author: 'Owner',
                    Content: e.SerializeDeckSpec(d),
                    ExportMode: 'clean',
                    Comments: [],
                    Suggestions: [],
                    IncludeHiddenSlides: false,
                    ContextUser: OWNER_USER,
                    Provider: currentProvider,
                    HostArtifactID: ARTIFACT_ID,
                })).Bytes
            ).Slides[0].Regions[0].MarkdownContent;

        const projection = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ProjectFrozenSnapshotForViewer');
        const clean = await read(null);
        expect(clean).toEqual(await read(original));
        expect(clean).toContain('SALESDATA');
        expect(projection).toHaveBeenCalledTimes(2);
        for (const [, user, provider] of projection.mock.calls) {
            expect(user).toBe(OWNER_USER);
            expect(provider).toBe(currentProvider);
        }
        snap.Rows[0].Data = 'TAMPERED';
        for (const bytes of [null, original]) {
            expect(await read(bytes)).not.toContain('TAMPERED');
            expect(await read(bytes)).toMatch(/unverified/i);
        }
    });

    it('C01 keeps malformed legacy decks intact instead of collapsing duplicate identities into maps', async () => {
        const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Duplicate');
        deck.Slides[1].SlideID = deck.Slides[0].SlideID;
        const content = JSON.stringify(deck);
        versionsById.set(VERSION_ID, { ID: VERSION_ID, ArtifactID: ARTIFACT_ID, VersionNumber: 1, Content: content });
        const room = await ArtifactCollaborationServer.Instance.GetOrCreateRoom(ARTIFACT_ID, OWNER_USER, currentProvider);
        expect(room!.Doc.getMap('slidesById').size).toBe(0);
        expect(room!.Doc.getText('content').toString()).toBe(content);
    });

    it('H05 repairs a stale or concatenated legacy text mirror under the server compaction lease', async () => {
        const server = ArtifactCollaborationServer.Instance;
        const engine = SlideDeckEngine.Instance;
        const deck = engine.CreateDefaultDeck('Concurrent Slides');
        const content = engine.SerializeDeckSpec(deck);
        const deckTypeId = '33333333-3333-4333-8333-333333333333';
        const mockDeckType = Object.defineProperties(
            Object.create(MJArtifactTypeEntity.prototype) as MJArtifactTypeEntity,
            {
                ID: { value: deckTypeId, enumerable: true },
                Name: { value: 'Presentation', enumerable: true },
                DriverClass: { value: 'SlideDeckArtifactViewerPlugin', enumerable: true },
            },
        );
        const existingTypes = ArtifactMetadataEngine.Instance.ArtifactTypes;
        artTypesSpy.mockReturnValue([...existingTypes, mockDeckType]);
        currentArtifactTypeId = deckTypeId;
        versionsById.set(VERSION_ID, { ID: VERSION_ID, ArtifactID: ARTIFACT_ID, VersionNumber: 1, Content: content });
        const room = await server.GetOrCreateRoom(ARTIFACT_ID, OWNER_USER, currentProvider);
        const mirror = room!.Doc.getText('content');
        mirror.insert(mirror.length, content);
        await server.CompactRoomToArtifactVersion(ARTIFACT_ID, OWNER_USER, { Provider: currentProvider });
        expect(JSON.parse(mirror.toString())).toEqual(JSON.parse(content));
    });

    it('records compliance audit events and enforces CanRead on Artifact.LogComplianceAudit', async () => {
        const helperRes = await WriteArtifactComplianceAudit(currentProvider, OWNER_USER, {
            AuditLogTypeName: 'Artifact Block Frozen',
            ArtifactID: ARTIFACT_ID,
            Summary: 'Froze KPI block',
            Details: { blockId: 'blk-1' },
        });
        expect(helperRes.Recorded).toBe(true);
        expect(auditRows).toHaveLength(1);
        expect(auditRows[0]?.['AuditLogTypeID']).toBe('alt-1');

        const opRes = await DispatchRemoteOperationInProcess<ArtifactComplianceAuditInput, ArtifactComplianceAuditOutput>(
            ARTIFACT_LOG_COMPLIANCE_AUDIT_KEY,
            {
                AuditLogTypeName: 'Artifact Exported',
                ArtifactID: ARTIFACT_ID,
                Summary: 'Exported PDF',
            },
            {},
            currentProvider,
            OWNER_USER,
        );
        expect(opRes.Success).toBe(true);
        expect(opRes.Output?.Recorded).toBe(true);
        expect(auditRows).toHaveLength(2);

        resolvePermsSpy!.mockResolvedValueOnce({
            ArtifactID: ARTIFACT_ID,
            CanRead: false,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            Source: 'Denied',
            Reason: 'denied',
        });
        const deniedRes = await DispatchRemoteOperationInProcess<ArtifactComplianceAuditInput, ArtifactComplianceAuditOutput>(
            ARTIFACT_LOG_COMPLIANCE_AUDIT_KEY,
            { AuditLogTypeName: 'Artifact Exported', ArtifactID: ARTIFACT_ID, Summary: 'Denied' },
            {},
            currentProvider,
            EDITOR_USER,
        );
        expect(deniedRes.Success).toBe(false);
        expect(deniedRes.ResultCode).toBe('ACCESS_DENIED');
    });

    it('enforces batch caps, CanEdit permissions, and deduplication in ArtifactEvaluateAiFormulaServerOperation', async () => {
        let llmCalls = 0;
        ArtifactEvaluateAiFormulaServerOperation.SetCompletionRunnerForTest(async (prompt, ctx) => {
            llmCalls++;
            return `summary:${prompt}:${ctx}`;
        });

        const res = await DispatchRemoteOperationInProcess<ArtifactEvaluateAiFormulaInput, ArtifactEvaluateAiFormulaOutput>(
            ARTIFACT_EVALUATE_AI_FORMULA_KEY,
            {
                ArtifactID: ARTIFACT_ID,
                Cells: [
                    { SheetID: 's1', Address: 'C1', Prompt: 'Summarize', ContextValuesJSON: '[10]', InputHash: 'h1' },
                    { SheetID: 's1', Address: 'C2', Prompt: 'Summarize', ContextValuesJSON: '[10]', InputHash: 'h1' },
                ],
            },
            {},
            currentProvider,
            OWNER_USER,
        );
        expect(res.Success).toBe(true);
        expect(llmCalls).toBe(1);
        expect(res.Output?.Results).toHaveLength(2);
        expect(res.Output?.Results[0]?.Value).toBe('summary:Summarize:[10]');
        expect(res.Output?.Results[1]?.Value).toBe('summary:Summarize:[10]');

        const oversized = Array.from({ length: MAX_AI_FORMULA_BATCH_CELLS + 1 }, (_v, idx) => ({
            SheetID: 's1',
            Address: `A${idx + 1}`,
            Prompt: 'Classify',
            ContextValuesJSON: '[]',
            InputHash: `h-${idx}`,
        }));
        const capRes = await DispatchRemoteOperationInProcess<ArtifactEvaluateAiFormulaInput, ArtifactEvaluateAiFormulaOutput>(
            ARTIFACT_EVALUATE_AI_FORMULA_KEY,
            { ArtifactID: ARTIFACT_ID, Cells: oversized },
            {},
            currentProvider,
            OWNER_USER,
        );
        expect(capRes.Success).toBe(false);
        expect(capRes.ResultCode).toBe('BATCH_LIMIT_EXCEEDED');

        resolvePermsSpy!.mockResolvedValueOnce({
            ArtifactID: ARTIFACT_ID,
            CanRead: true,
            CanEdit: false,
            CanDelete: false,
            CanShare: false,
            Source: 'ArtifactPermission',
            Reason: 'read-only',
        });
        const editDenied = await DispatchRemoteOperationInProcess<ArtifactEvaluateAiFormulaInput, ArtifactEvaluateAiFormulaOutput>(
            ARTIFACT_EVALUATE_AI_FORMULA_KEY,
            {
                ArtifactID: ARTIFACT_ID,
                Cells: [{ SheetID: 's1', Address: 'C1', Prompt: 'Summarize', ContextValuesJSON: '[]', InputHash: 'h1' }],
            },
            {},
            currentProvider,
            EDITOR_USER,
        );
        expect(editDenied.Success).toBe(false);
        expect(editDenied.ResultCode).toBe('ACCESS_DENIED');
    });

    it('M01 binds server provenance to each independently signed slide directive', () => {
        const deck = SlideDeckEngine.Instance.CreateDefaultDeck();
        const slide = SlideDeckEngine.Instance.CreateSlide('TitleAndBody');
        deck.Slides = [slide];
        const region = slide.Regions[0];
        region.MarkdownContent = ['a', 'b'].map(BlockID => {
            const source = { BlockID, Kind: 'EntityView', EntityName: 'MJ: Users' } as const;
            const snapshot = {
                FrozenAt: '2026-01-01T00:00:00.000Z', FrozenByUserID: OWNER_ID, FrozenByUserName: 'Owner',
                Columns: [{ Name: 'Name', DisplayName: 'Name' }], Rows: [{ Name: 'Alice' }], TotalRowCount: 1,
                SecurityWarningAcknowledged: true, Binding: BuildBlockIdentityBinding(source, ARTIFACT_ID),
            };
            return DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective({
                ...source, Mode: 'Frozen', FrozenSnapshot: { ...snapshot, SnapshotContentHash: ComputeFrozenSnapshotHash(snapshot) },
            });
        }).join('\n');
        const inspected = InspectFrozenGuestShareContent(JSON.stringify(deck), null, 'Text', ARTIFACT_ID);
        expect(inspected.UnfrozenReason).toBeNull();
        expect(inspected.FrozenProvenance.map(item => item.TargetID)).toEqual(
            ['a', 'b'].map(id => [slide.SlideID, region.RegionID, id].join(':'))
        );
    });

    it('issues Frozen-only guest share links, rejects Live blocks, resolves valid tokens, and honors revocation', async () => {
        // Editor without CanShare cannot create a guest link
        const shareDenied = await DispatchRemoteOperationInProcess<CreateGuestShareLinkInput, CreateGuestShareLinkOutput>(
            ARTIFACT_CREATE_GUEST_SHARE_LINK_KEY,
            { ArtifactID: ARTIFACT_ID, ExpiresInHours: 24 },
            {},
            currentProvider,
            EDITOR_USER,
        );
        expect(shareDenied.Success).toBe(false);
        expect(shareDenied.ResultCode).toBe('ACCESS_DENIED');

        // Non-frozen live block is rejected (Frozen-only invariant)
        versionsById.set(VERSION_ID, {
            ID: VERSION_ID,
            ArtifactID: ARTIFACT_ID,
            VersionNumber: 1,
            Content: [
                '# Live Report',
                '',
                ':::mj-block',
                '{"BlockID":"b1","Kind":"EntityView","Mode":"Live","EntityName":"MJ: Users"}',
                ':::',
            ].join('\n'),
            Configuration: '{}',
        });
        const liveRejected = await DispatchRemoteOperationInProcess<CreateGuestShareLinkInput, CreateGuestShareLinkOutput>(
            ARTIFACT_CREATE_GUEST_SHARE_LINK_KEY,
            { ArtifactID: ARTIFACT_ID, ExpiresInHours: 24 },
            {},
            currentProvider,
            OWNER_USER,
        );
        expect(liveRejected.Success).toBe(false);
        expect(liveRejected.ResultCode).toBe('FROZEN_REQUIRED');

        // Frozen block succeeds when snapshot carries valid acknowledgement & HMAC signature
        const snapPayload = {
            FrozenAt: '2026-01-01T00:00:00.000Z',
            FrozenByUserID: OWNER_ID,
            FrozenByUserName: 'Owner User',
            Columns: [{ Name: 'Name', DisplayName: 'Name' }],
            Rows: [{ Name: 'Alice' }],
            TotalRowCount: 1,
            SecurityWarningAcknowledged: true,
            Binding: BuildBlockIdentityBinding(
                { BlockID: 'b1', Kind: 'EntityView', EntityName: 'MJ: Users' },
                ARTIFACT_ID,
            ),
        };
        const frozenSnapshot: FrozenBlockSnapshot = {
            ...snapPayload,
            SnapshotContentHash: ComputeFrozenSnapshotHash(snapPayload),
        };
        versionsById.set(VERSION_ID, {
            ID: VERSION_ID,
            ArtifactID: ARTIFACT_ID,
            VersionNumber: 2,
            Name: 'Frozen Board Pack',
            ContentMode: 'Text',
            Content: [
                '# Frozen Report',
                '',
                ':::mj-block',
                JSON.stringify({
                    BlockID: 'b1',
                    Kind: 'EntityView',
                    Mode: 'Frozen',
                    EntityName: 'MJ: Users',
                    FrozenSnapshot: frozenSnapshot,
                }),
                ':::',
            ].join('\n'),
            Configuration: '{}',
        });

        const issuedRes = await DispatchRemoteOperationInProcess<CreateGuestShareLinkInput, CreateGuestShareLinkOutput>(
            ARTIFACT_CREATE_GUEST_SHARE_LINK_KEY,
            { ArtifactID: ARTIFACT_ID, VersionID: VERSION_ID, ExpiresInHours: 48, Label: 'External Auditors' },
            {},
            currentProvider,
            OWNER_USER,
        );
        expect(issuedRes.Success).toBe(true);
        const issued = issuedRes.Output!;
        expect(issued.ShareMode).toBe('Frozen');
        expect(issued.Token).toMatch(/^mj_ml_/);
        expect(issued.MagicLinkInviteID).toBeTruthy();
        expect(issued.ShareUrlPath).toContain('/magic-link/redeem?token=');

        // Component artifacts execute client code and are rejected from guest sharing
        currentArtifactTypeId = '99999999-9999-4999-8999-999999999999';
        const componentRejected = await DispatchRemoteOperationInProcess<CreateGuestShareLinkInput, CreateGuestShareLinkOutput>(
            ARTIFACT_CREATE_GUEST_SHARE_LINK_KEY,
            { ArtifactID: ARTIFACT_ID, VersionID: VERSION_ID, ExpiresInHours: 24 },
            {},
            currentProvider,
            OWNER_USER,
        );
        expect(componentRejected.Success).toBe(false);
        expect(componentRejected.ResultCode).toBe('FROZEN_REQUIRED');
        currentArtifactTypeId = ART_TYPE_ID;

        const resolver = new PublicGuestShareResolver();
        const makeMagicLinkGuestCtx = (inviteId: string, overrides?: { anonymous?: boolean; resourceType?: string }): AppContext =>
            ({
                ClientIp: '198.51.100.77',
                userPayload: {
                    email: 'anonymous@magic-link.local',
                    sessionId: 'ml-sess-1',
                    userRecord: Object.assign(Object.create(UserInfo.prototype) as UserInfo, {
                        ID: 'ecaf2a70-d33f-4484-9b7a-8b93a84a16f4',
                        IsActive: true,
                        IsMagicLinkAnonymous: overrides?.anonymous ?? true,
                        MagicLinkScope: {
                            ResourceType: overrides?.resourceType ?? 'Artifacts',
                            ResourceID: ARTIFACT_ID,
                            ApplicationID: '88888888-8888-4888-8888-888888888888',
                            RoleName: 'Magic Link Baseline',
                        },
                    }),
                    tokenExpiresAtMs: Date.now() + 3600_000,
                    magicLinkScopes: [
                        {
                            inviteId,
                            appId: '88888888-8888-4888-8888-888888888888',
                            resourceType: overrides?.resourceType ?? 'Artifacts',
                            resourceId: ARTIFACT_ID,
                        },
                    ],
                },
                providers: [{ type: 'Read-Only', provider: currentProvider }],
            }) as AppContext;

        const resolvedRes = await resolver.ResolveGuestArtifactSnapshot(
            makeMagicLinkGuestCtx(issued.MagicLinkInviteID!),
        );
        expect(resolvedRes.Valid).toBe(true);
        expect(resolvedRes.ReadOnly).toBe(true);
        expect(resolvedRes.ShareMode).toBe('Frozen');
        expect(resolvedRes.Title).toBe('Frozen Board Pack');

        // Wrong ResourceType / non-anonymous callers fail closed
        const wrongScopeRes = await resolver.ResolveGuestArtifactSnapshot(
            makeMagicLinkGuestCtx(issued.MagicLinkInviteID!, { resourceType: 'Dashboards' }),
        );
        expect(wrongScopeRes.Valid).toBe(false);
        expect(wrongScopeRes.ErrorCode).toBe('ACCESS_DENIED');

        // Revoking invalidates the backing MagicLinkInvite immediately
        const revokedRes = await DispatchRemoteOperationInProcess<RevokeGuestShareLinkInput, RevokeGuestShareLinkOutput>(
            ARTIFACT_REVOKE_GUEST_SHARE_LINK_KEY,
            { ArtifactID: ARTIFACT_ID, VersionID: VERSION_ID, LinkID: issued.LinkID },
            {},
            currentProvider,
            OWNER_USER,
        );
        expect(revokedRes.Output?.Revoked).toBe(true);

        const afterRevokeRes = await resolver.ResolveGuestArtifactSnapshot(
            makeMagicLinkGuestCtx(issued.MagicLinkInviteID!),
        );
        expect(afterRevokeRes.Valid).toBe(false);
        expect(afterRevokeRes.ErrorCode).toBe('REVOKED');

        // S10: Magic Link guest sessions are blocked from DocumentCollaborationResolver,
        // while internal authenticated callers forward upstream JWT tokenExpiresAtMs into IssueTicket
        const collabResolver = new DocumentCollaborationResolver();
        const shortExpMs = Date.now() + 15_000;
        const issueTicketSpy = vi.spyOn(ArtifactCollaborationServer.Instance, 'IssueTicket').mockReturnValue({
            Ticket: 'mock-ws-ticket',
            ExpiresAt: new Date(shortExpMs).toISOString(),
        });
        const guestTicketCtx = makeMagicLinkGuestCtx(issued.MagicLinkInviteID!);
        const blockedGuestTicketRes = await collabResolver.MintArtifactCollaborationTicket(ARTIFACT_ID, guestTicketCtx);
        expect(blockedGuestTicketRes.Success).toBe(false);
        expect(blockedGuestTicketRes.ErrorMessage).toContain('Magic Link');
        expect(issueTicketSpy).not.toHaveBeenCalled();

        const internalUserCtx = {
            providers: [{ provider: currentProvider, type: 'Read-Write' }],
            userPayload: {
                email: OWNER_USER.Email,
                userRecord: OWNER_USER,
                sessionId: 'sess-owner-1',
                tokenExpiresAtMs: shortExpMs,
            },
        } as Partial<AppContext> as AppContext;
        const ticketRes = await collabResolver.MintArtifactCollaborationTicket(ARTIFACT_ID, internalUserCtx);
        expect(ticketRes.Success).toBe(true);
        expect(issueTicketSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                ArtifactID: ARTIFACT_ID,
                TokenExpiresAtMs: shortExpMs,
            }),
        );
        expect(Date.parse(ticketRes.ExpiresAt!)).toBeLessThanOrEqual(shortExpMs + 50);

        // Explorer redirect fail-loud gate when magicLink.explorerUrl is unset under wildcard CORS
        const origExplorerUrl = configInfo.magicLink.explorerUrl;
        const origCors = configInfo.cors.allowedOrigins;
        const origEnvExplorer = process.env.MJ_MAGIC_LINK_EXPLORER_URL;
        try {
            configInfo.magicLink.explorerUrl = '';
            delete process.env.MJ_MAGIC_LINK_EXPLORER_URL;
            configInfo.cors.allowedOrigins = ['*'];
            MagicLinkService.SetActiveInstance(null);

            const createOp = new CreateGuestShareLinkServerOperation();
            const noOriginRes = await createOp.ExecuteServer(
                { ArtifactID: ARTIFACT_ID, VersionID: VERSION_ID },
                {
                    provider: currentProvider,
                    user: OWNER_USER,
                    emitProgress: () => undefined,
                },
            );
            expect(noOriginRes.Success).toBe(false);
            expect(noOriginRes.ResultCode).toBe('CONFIG_ERROR');

            // Concrete cors.allowedOrigins + matching requestOrigin succeeds and binds &rt=
            configInfo.cors.allowedOrigins = ['https://portal.example.org'];
            MagicLinkService.SetActiveInstance(null);
            const originRes = await createOp.ExecuteServer(
                { ArtifactID: ARTIFACT_ID, VersionID: VERSION_ID },
                {
                    provider: currentProvider,
                    user: OWNER_USER,
                    emitProgress: () => undefined,
                    requestOrigin: 'https://portal.example.org',
                },
            );
            expect(originRes.Success).toBe(true);
            expect(originRes.Output?.ShareUrlPath).toContain('rt=');
        } finally {
            configInfo.magicLink.explorerUrl = origExplorerUrl;
            configInfo.cors.allowedOrigins = origCors;
            if (origEnvExplorer !== undefined) {
                process.env.MJ_MAGIC_LINK_EXPLORER_URL = origEnvExplorer;
            } else {
                delete process.env.MJ_MAGIC_LINK_EXPLORER_URL;
            }
            MagicLinkService.SetActiveInstance(null);
        }
    });

    it('enforces Document locks, Slide locks, and Spreadsheet ProtectedRanges in ArtifactCollaborationServer', async () => {
        const resetRoom = async () => {
            workingStatesByArtId.clear();
            await ArtifactCollaborationServer.Instance.Shutdown();
            Reflect.set(ArtifactCollaborationServer.Instance, '_shuttingDown', false);
            ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(currentProvider);
        };

        // 1. Document lock
        const docOrig = ['# Doc', '<!-- mj-lock: owner-only -->', '## Terms', 'Locked terms.', '## Notes', 'Open notes.'].join(
            '\n',
        );
        versionsById.set(VERSION_ID, {
            ID: VERSION_ID,
            ArtifactID: ARTIFACT_ID,
            VersionNumber: 1,
            Content: docOrig,
        });
        await resetRoom();
        const docMutateLocked = [
            '# Doc',
            '<!-- mj-lock: owner-only -->',
            '## Terms',
            'Tampered terms!',
            '## Notes',
            'Open notes.',
        ].join('\n');
        const deniedDoc = await ArtifactCollaborationServer.Instance.ApplyServerContentMutation(
            ARTIFACT_ID,
            docMutateLocked,
            EDITOR_USER,
            false,
        );
        expect(deniedDoc.Success).toBe(false);
        expect(deniedDoc.ErrorMessage).toMatch(/owner-only/i);

        const ownerDoc = await ArtifactCollaborationServer.Instance.ApplyServerContentMutation(
            ARTIFACT_ID,
            docMutateLocked,
            OWNER_USER,
            false,
        );
        expect(ownerDoc.Success).toBe(true);

        // 2. Slide lock
        const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Locked Deck');
        deck.Slides[0]!.Locked = true;
        deck.Slides[0]!.LockedByUserID = OWNER_ID;
        const deckOrigJson = SlideDeckEngine.Instance.SerializeDeckSpec(deck);
        deck.Slides[0]!.Title = 'Altered Slide Title';
        const deckMutatedJson = SlideDeckEngine.Instance.SerializeDeckSpec(deck);

        await resetRoom();
        versionsById.set(VERSION_ID, {
            ID: VERSION_ID,
            ArtifactID: ARTIFACT_ID,
            VersionNumber: 2,
            Content: deckOrigJson,
        });
        const deniedSlide = await ArtifactCollaborationServer.Instance.ApplyServerContentMutation(
            ARTIFACT_ID,
            deckMutatedJson,
            EDITOR_USER,
            false,
        );
        expect(deniedSlide.Success).toBe(false);
        expect(deniedSlide.ErrorMessage).toMatch(/locked/i);

        // 3. Spreadsheet ProtectedRange
        const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Protected Budget');
        const sheetId = wb.ActiveSheetID;
        SpreadsheetEngine.Instance.SetCell(wb, sheetId, 'A1', { Value: 100 }, false);
        SpreadsheetEngine.Instance.AddProtectedRange(wb, sheetId, {
            RangeID: 'pr-1',
            Range: 'A1:B2',
            LockedByUserID: OWNER_ID,
        });
        const wbOrigJson = SpreadsheetEngine.Instance.SerializeWorkbook(wb);
        const tamperedWb = JSON.parse(wbOrigJson) as ReturnType<typeof SpreadsheetEngine.Instance.ParseWorkbook>;
        tamperedWb.Worksheets[0]!.Cells['A1'] = { Value: 999, RawValue: '999', DataType: 'number' };
        const wbMutatedJson = SpreadsheetEngine.Instance.SerializeWorkbook(tamperedWb);

        await resetRoom();
        versionsById.set(VERSION_ID, {
            ID: VERSION_ID,
            ArtifactID: ARTIFACT_ID,
            VersionNumber: 3,
            Content: wbOrigJson,
        });
        const deniedSheet = await ArtifactCollaborationServer.Instance.ApplyServerContentMutation(
            ARTIFACT_ID,
            wbMutatedJson,
            EDITOR_USER,
            false,
        );
        expect(deniedSheet.Success).toBe(false);
        expect(deniedSheet.ErrorMessage).toMatch(/protected range/i);
    });

    it('NW-1: allows CanShare (without CanEdit) guest share creation/revocation, scrubs secrets, and resolves unauthenticated public guest shares', async () => {
        const shareOnlyId = '66666666-6666-4666-8666-666666666666';
        const shareOnlyUser = {
            ID: shareOnlyId,
            Name: 'Share Only User',
            Email: 'shareonly@example.com',
            IsActive: true,
        } as UserInfo;
        usersListSpy?.mockReturnValue([OWNER_USER, EDITOR_USER, shareOnlyUser]);

        resolvePermsSpy?.mockImplementation(async (_p, _aid, u) => ({
            ArtifactID: ARTIFACT_ID,
            CanRead: true,
            CanEdit: u.ID === OWNER_ID,
            CanDelete: u.ID === OWNER_ID,
            CanShare: u.ID === OWNER_ID || u.ID === shareOnlyId,
            Source: u.ID === OWNER_ID ? 'Owner' : 'ArtifactPermission',
            Reason: 'mocked',
        }));

        const snapPayload = {
            FrozenAt: '2026-01-01T00:00:00.000Z',
            FrozenByUserID: OWNER_ID,
            FrozenByUserName: 'Owner User',
            Columns: [{ Name: 'Name', DisplayName: 'Name' }],
            Rows: [{ Name: 'Alice' }],
            TotalRowCount: 1,
            SecurityWarningAcknowledged: true,
            Binding: BuildBlockIdentityBinding(
                { BlockID: 'b-frozen', Kind: 'EntityView', EntityName: 'MJ: Users' },
                ARTIFACT_ID,
            ),
        };
        const validSnap: FrozenBlockSnapshot = {
            ...snapPayload,
            SnapshotContentHash: ComputeFrozenSnapshotHash(snapPayload),
        };
        const originalConfig = JSON.stringify({
            previewSnapshot: { Kind: 'doc', Heading: 'Executive Summary' },
            guestShareLinks: [{ id: 'legacy-secret-entry' }],
            webhookSecret: 'super-secret-value',
        });
        versionsById.set(VERSION_ID, {
            ID: VERSION_ID,
            ArtifactID: ARTIFACT_ID,
            VersionNumber: 7,
            Name: 'Q4 Audit Pack',
            ContentMode: 'Text',
            Content: [
                '# Q4 Audit',
                ':::mj-block',
                JSON.stringify({
                    BlockID: 'b-frozen',
                    Kind: 'EntityView',
                    Mode: 'Frozen',
                    EntityName: 'MJ: Users',
                    FrozenSnapshot: validSnap,
                }),
                ':::',
            ].join('\n'),
            Configuration: originalConfig,
        });

        const issuedRes = await DispatchRemoteOperationInProcess<CreateGuestShareLinkInput, CreateGuestShareLinkOutput>(
            ARTIFACT_CREATE_GUEST_SHARE_LINK_KEY,
            { ArtifactID: ARTIFACT_ID, VersionID: VERSION_ID, ExpiresInHours: 24, Label: 'Board Review' },
            {},
            currentProvider,
            shareOnlyUser,
        );
        expect(issuedRes.Success).toBe(true);
        const inviteId = issuedRes.Output!.MagicLinkInviteID!;
        expect(versionsById.get(VERSION_ID)?.['Configuration']).toBe(originalConfig);

        const resolver = new PublicGuestShareResolver();
        // Unauthenticated GraphQL requests fail closed on ResolveGuestArtifactSnapshot (no @Public())
        const unauthCtx: AppContext = {
            userPayload: { email: '', userRecord: null, sessionId: '' },
            providers: [{ type: 'Read-Only', provider: currentProvider }],
        };
        const unauthResolved = await resolver.ResolveGuestArtifactSnapshot(unauthCtx);
        expect(unauthResolved.Valid).toBe(false);
        expect(unauthResolved.ErrorCode).toBe('ACCESS_DENIED');

        // Magic-Link-authenticated anonymous resource-share session resolves and scrubs secrets
        const magicLinkCtx: AppContext = {
            ClientIp: '198.51.100.88',
            userPayload: {
                email: 'anonymous@magic-link.local',
                sessionId: 'ml-sess-2',
                userRecord: Object.assign(Object.create(UserInfo.prototype) as UserInfo, {
                    ID: 'ecaf2a70-d33f-4484-9b7a-8b93a84a16f4',
                    IsActive: true,
                    IsMagicLinkAnonymous: true,
                    MagicLinkScope: {
                        ResourceType: 'Artifacts',
                        ResourceID: ARTIFACT_ID,
                        ApplicationID: '88888888-8888-4888-8888-888888888888',
                        RoleName: 'Magic Link Baseline',
                    },
                }),
                tokenExpiresAtMs: Date.now() + 3600_000,
                magicLinkScopes: [
                    {
                        inviteId,
                        appId: '88888888-8888-4888-8888-888888888888',
                        resourceType: 'Artifacts',
                        resourceId: ARTIFACT_ID,
                    },
                ],
            },
            providers: [{ type: 'Read-Only', provider: currentProvider }],
        };
        const gqlResolved = await resolver.ResolveGuestArtifactSnapshot(magicLinkCtx);
        expect(gqlResolved.Success).toBe(true);
        expect(gqlResolved.Valid).toBe(true);
        expect(gqlResolved.ReadOnly).toBe(true);
        expect(gqlResolved.ShareMode).toBe('Frozen');
        expect(gqlResolved.VersionNumber).toBe(7);
        const scrubbedCfg = JSON.parse(gqlResolved.Configuration ?? '{}') as JsonObject;
        expect(scrubbedCfg['previewSnapshot']).toBeDefined();
        expect(scrubbedCfg['guestShareLinks']).toBeUndefined();
        expect(scrubbedCfg['webhookSecret']).toBeUndefined();

        // Rejects spreadsheet live table with Mode !== 'Frozen'
        versionsById.set(VERSION_ID, {
            ID: VERSION_ID,
            ArtifactID: ARTIFACT_ID,
            VersionNumber: 8,
            ContentMode: 'Text',
            Content: JSON.stringify({
                WorkbookID: 'wb-1',
                Worksheets: [
                    {
                        SheetID: 's1',
                        Name: 'Sheet1',
                        LiveTables: [{ TableID: 'lt-1', Title: 'Live Table' }],
                        Cells: {},
                    },
                ],
            }),
            Configuration: '{}',
        });
        const liveTableRejected = await DispatchRemoteOperationInProcess<CreateGuestShareLinkInput, CreateGuestShareLinkOutput>(
            ARTIFACT_CREATE_GUEST_SHARE_LINK_KEY,
            { ArtifactID: ARTIFACT_ID, VersionID: VERSION_ID },
            {},
            currentProvider,
            shareOnlyUser,
        );
        expect(liveTableRejected.Success).toBe(false);
        expect(liveTableRejected.ResultCode).toBe('FROZEN_REQUIRED');

        // Dual-field EmbeddedArtifacts with valid FrozenSnapshot + unfrozen InlineContentJSON must still fail closed
        const dualSnapPayload = {
            FrozenAt: '2026-01-01T00:00:00.000Z',
            FrozenByUserID: OWNER_ID,
            FrozenByUserName: 'Owner User',
            Columns: [{ Name: 'A', DisplayName: 'A' }],
            Rows: [{ A: 1 }],
            TotalRowCount: 1,
            SecurityWarningAcknowledged: true,
            Binding: {
                ArtifactID: NormalizeUUID(ARTIFACT_ID),
                BlockID: 'emb-dual',
                Kind: 'EmbeddedArtifact',
                SourceTargetID: NormalizeUUID(ARTIFACT_ID),
            },
        };
        versionsById.set(VERSION_ID, {
            ID: VERSION_ID,
            ArtifactID: ARTIFACT_ID,
            VersionNumber: 9,
            ContentMode: 'Text',
            Content: JSON.stringify({
                WorkbookID: 'wb-dual',
                Worksheets: [
                    {
                        SheetID: 's1',
                        Name: 'Sheet1',
                        Cells: {},
                        EmbeddedArtifacts: [
                            {
                                EmbedID: 'emb-dual',
                                ArtifactID: ARTIFACT_ID,
                                Mode: 'Frozen',
                                FrozenSnapshot: {
                                    ...dualSnapPayload,
                                    SnapshotContentHash: ComputeFrozenSnapshotHash(dualSnapPayload),
                                },
                                InlineContentJSON: JSON.stringify({
                                    WorkbookID: 'nested-wb',
                                    Worksheets: [
                                        {
                                            SheetID: 'ns1',
                                            Name: 'Nested',
                                            Cells: { A1: { Formula: '=MJ.QUERY("SELECT * FROM Secret")' } },
                                        },
                                    ],
                                }),
                            },
                        ],
                    },
                ],
            }),
            Configuration: '{}',
        });
        const dualEmbedRejected = await DispatchRemoteOperationInProcess<CreateGuestShareLinkInput, CreateGuestShareLinkOutput>(
            ARTIFACT_CREATE_GUEST_SHARE_LINK_KEY,
            { ArtifactID: ARTIFACT_ID, VersionID: VERSION_ID },
            {},
            currentProvider,
            shareOnlyUser,
        );
        expect(dualEmbedRejected.Success).toBe(false);
        expect(dualEmbedRejected.ResultCode).toBe('FROZEN_REQUIRED');
    });

    it('P0-12 & P1-4 & NW-5: closes Slide/Sheet lock bypasses, preserves workbook timestamps on hydrate, and validates RedisTicketReplayStore + ZSET HasRoomPeers', async () => {
        const resetRoom = async () => {
            workingStatesByArtId.clear();
            await ArtifactCollaborationServer.Instance.Shutdown();
            Reflect.set(ArtifactCollaborationServer.Instance, '_shuttingDown', false);
            ArtifactCollaborationServer.Instance.SetMetadataProviderOverride(currentProvider);
        };

        // 1. P0-12: Unlocked slide containing a locked mj-block region cannot be deleted by non-owner
        const deck = SlideDeckEngine.Instance.CreateDefaultDeck('Deck With Locked Region');
        const slideOne = deck.Slides[0]!;
        slideOne.Locked = false;
        slideOne.Regions.push({
            RegionID: 'reg-locked-1',
            Kind: 'mj-block',
            Zone: 'body',
            Locked: true,
            LockedByUserID: OWNER_ID,
            BlockSpec: {
                BlockID: 'blk-1',
                Kind: 'EntityView',
                Mode: 'Live',
                EntityName: 'MJ: Users',
            },
        });
        const deckBefore = SlideDeckEngine.Instance.SerializeDeckSpec(deck);
        deck.Slides = []; // non-owner deletes entire slide holding locked region
        const deckAfterDelete = SlideDeckEngine.Instance.SerializeDeckSpec(deck);

        await resetRoom();
        versionsById.set(VERSION_ID, {
            ID: VERSION_ID,
            ArtifactID: ARTIFACT_ID,
            VersionNumber: 10,
            Content: deckBefore,
        });
        const deleteBlocked = await ArtifactCollaborationServer.Instance.ApplyServerContentMutation(
            ARTIFACT_ID,
            deckAfterDelete,
            EDITOR_USER,
            false,
        );
        expect(deleteBlocked.Success).toBe(false);
        expect(deleteBlocked.ErrorMessage).toMatch(/locked/i);

        // 2. P1-4: Hydrating a cold-open workbook preserves original ModifiedAt timestamp (no false DirtyVersion)
        const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('Cold Open Sheet');
        wb.ModifiedAt = '2025-05-01T12:00:00.000Z';
        const wbJson = SpreadsheetEngine.Instance.SerializeWorkbook(wb, { preserveTimestamps: true });
        await resetRoom();
        versionsById.set(VERSION_ID, {
            ID: VERSION_ID,
            ArtifactID: ARTIFACT_ID,
            VersionNumber: 11,
            Content: wbJson,
        });
        const room = await ArtifactCollaborationServer.Instance.GetOrCreateRoom(ARTIFACT_ID, OWNER_USER, currentProvider);
        expect(room).not.toBeNull();
        expect(room!.DirtyVersion).toBe(false);

        // 3. NW-5: RedisTicketReplayStore single-use SET PX NX + RedisYjsRoomRelay ZSET peer detection
        const ticketStoreSet = new Set<string>();
        const zsetMembers = new Map<string, number>();
        const mockRedisClient = {
            set: vi.fn(async (key: string, _val: string, _px: string, _ttl: number, _nx: string) => {
                if (ticketStoreSet.has(key)) return null;
                ticketStoreSet.add(key);
                return 'OK';
            }),
            zremrangebyscore: vi.fn(async (_key: string, _min: number, max: number) => {
                for (const [member, score] of Array.from(zsetMembers.entries())) {
                    if (score <= max) zsetMembers.delete(member);
                }
                return 0;
            }),
            zadd: vi.fn(async (_key: string, score: number, member: string) => {
                zsetMembers.set(member, score);
                return 1;
            }),
            pexpire: vi.fn(async () => 1),
            zrange: vi.fn(async () => Array.from(zsetMembers.keys())),
            zrem: vi.fn(async (_key: string, member: string) => {
                zsetMembers.delete(member);
                return 1;
            }),
        };
        const mockRedisProvider = Object.defineProperties(
            Object.create(RedisLocalStorageProvider.prototype) as RedisLocalStorageProvider,
            {
                Client: { value: mockRedisClient, enumerable: true, configurable: true },
                IsPubSubEnabled: { value: false, enumerable: true, configurable: true },
                TryAcquireLease: { value: vi.fn(async () => true), enumerable: true, configurable: true },
                ReleaseLease: { value: vi.fn(async () => undefined), enumerable: true, configurable: true },
            },
        );

        const ticketStore = new RedisTicketReplayStore(mockRedisProvider);
        expect(await ticketStore.ConsumeNonce('nonce-abc', 30_000)).toBe(true);
        expect(await ticketStore.ConsumeNonce('nonce-abc', 30_000)).toBe(false);

        const relaySelf = new RedisYjsRoomRelay(mockRedisProvider, 'node-self');
        zsetMembers.set('node-self', Date.now() + 30_000);
        expect(await relaySelf.HasRoomPeers('room-1')).toBe(false);
        zsetMembers.set('node-peer-expired', Date.now() - 100);
        expect(await relaySelf.HasRoomPeers('room-1')).toBe(false);
        zsetMembers.set('node-peer-live', Date.now() + 30_000);
        expect(await relaySelf.HasRoomPeers('room-1')).toBe(true);
    });

    it('PR1-S22 (§2.7.4): enforces host-bound frozen Diagram/Workflow projection, blanks denied snapshots, and rejects tampered scenes on export', async () => {
        const testSecret = 'icf-mjserver-frozen-hmac-secret-at-least-32-utf8-bytes-2026!';
        DocumentLiveBlockEngine.Instance.SetSigningSecret(testSecret);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanDelete: false,
            CanShare: false,
            Source: 'Owner',
        });

        const wfId = '66666666-6666-4666-8666-666666666666';
        const wfVerId = '77777777-7777-4777-8777-777777777777';
        const wfDraftJson = JSON.stringify({
            SchemaVersion: 1,
            Kind: 'Flow',
            Revision: 1,
            Agent: { Name: 'ICF Board Motion Review', Description: 'SENTINEL_SERVER_DESC' },
            Base: {},
            ActionsByID: {},
            PromptsByID: {},
            SubAgentsByID: {},
            TriggersByID: {},
            Notifications: null,
            FixtureRefsByStepID: {},
            StepsByID: {
                's-1': {
                    Name: 'Motion Intake',
                    StepType: 'Human',
                    StartingStep: true,
                    Sequence: 1,
                    PositionX: 80,
                    PositionY: 60,
                    Width: 220,
                    Height: 80,
                    PromptText: 'SENTINEL_SERVER_PROMPT',
                    ActionInputMapping: { secret: 'SENTINEL_SERVER_INPUT' },
                    ActionOutputMapping: { out: 'SENTINEL_SERVER_OUTPUT' },
                },
                's-2': {
                    Name: 'Record Outcome',
                    StepType: 'Human',
                    StartingStep: false,
                    Sequence: 2,
                    PositionX: 80,
                    PositionY: 220,
                    Width: 220,
                    Height: 80,
                },
            },
            PathsByID: {
                'p-1': {
                    OriginStepID: 's-1',
                    DestinationStepID: 's-2',
                    Priority: 1,
                    Sequence: 1,
                    Condition: 'SENTINEL_SERVER_CONDITION',
                },
            },
        });

        const serverProvider = {
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Artifacts') {
                    return { Success: true, Results: [{ ID: wfId, Name: 'ICF Board Motion Review', Type: 'Workflow', UserID: OWNER_ID }] };
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return {
                        Success: true,
                        Results: [{ ID: wfVerId, ArtifactID: wfId, VersionNumber: 1, ContentMode: 'Text', Content: wfDraftJson, Configuration: null }],
                    };
                }
                return { Success: true, Results: [] };
            }),
            RunViews: vi.fn(async (batch: Array<{ EntityName: string }>) =>
                Promise.all(batch.map((p) => (serverProvider.RunView as (x: { EntityName: string }) => Promise<unknown>)(p))),
            ),
            EntityByName: () => undefined,
        } as unknown as IMetadataProvider;
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(serverProvider as unknown as RunView);

        const freeze = await DocumentLiveBlockEngine.Instance.FreezeBlock(
            {
                BlockID: 'srv-wf-blk',
                Kind: 'Artifact',
                Mode: 'Live',
                ArtifactID: wfId,
                ArtifactType: 'Workflow',
                EmbedMode: 'Link',
            },
            OWNER_USER,
            true,
            serverProvider,
            testSecret,
            ARTIFACT_ID,
        );
        expect(freeze.Success).toBe(true);
        const frozenSpec = freeze.UpdatedSpec!;
        expect(JSON.stringify(frozenSpec)).not.toContain('SENTINEL_SERVER_');
        expect(JSON.stringify(frozenSpec)).toContain('Motion Intake');

        // Export projection succeeds with matching hostArtifactId, and blocks with mismatched hostArtifactId
        const md = `# ICF Briefing\n\n${DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(frozenSpec)}`;
        const exportedOk = DocumentLiveBlockEngine.Instance.ProjectMarkdownForExport(md, EDITOR_USER, serverProvider, ARTIFACT_ID);
        expect(exportedOk).toContain('Motion Intake');
        expect(exportedOk).not.toContain('Unverified frozen snapshot');

        const exportedWrongHost = DocumentLiveBlockEngine.Instance.ProjectMarkdownForExport(
            md,
            EDITOR_USER,
            serverProvider,
            '99999999-9999-4999-8999-999999999999',
        );
        expect(exportedWrongHost).toContain('Unverified frozen snapshot');
        expect(exportedWrongHost).not.toContain('Motion Intake');

        // Missing hostArtifactId fails closed on direct ProjectFrozenSnapshotForViewer
        const deniedNoHost = DocumentLiveBlockEngine.Instance.ProjectFrozenSnapshotForViewer(frozenSpec, EDITOR_USER, serverProvider);
        expect(deniedNoHost.Allowed).toBe(false);
        expect(deniedNoHost.Snapshot?.ArtifactContentSnapshot).toBe('');

        // Direct DocumentLiveBlockEngine.ExecuteBlock enforces trusted hostArtifactId (correct / wrong / missing)
        const execOk = await DocumentLiveBlockEngine.Instance.ExecuteBlock(frozenSpec, EDITOR_USER, serverProvider, undefined, ARTIFACT_ID);
        expect(execOk.Success).toBe(true);
        expect(execOk.AccessDenied).toBeFalsy();
        expect(execOk.ArtifactContent).toContain('Motion Intake');
        expect(execOk.ArtifactContent).not.toContain('SENTINEL_SERVER_');

        const execWrongHost = await DocumentLiveBlockEngine.Instance.ExecuteBlock(
            frozenSpec,
            EDITOR_USER,
            serverProvider,
            undefined,
            '99999999-9999-4999-8999-999999999999',
        );
        expect(execWrongHost.Success).toBe(false);
        expect(execWrongHost.AccessDenied).toBe(true);

        const execNoHost = await DocumentLiveBlockEngine.Instance.ExecuteBlock(frozenSpec, EDITOR_USER, serverProvider);
        expect(execNoHost.Success).toBe(false);
        expect(execNoHost.AccessDenied).toBe(true);

        // Real DocumentCollaborationResolver: FreezeDocumentLiveBlock, VerifyFrozenBlockSnapshot,
        // live ExecuteDocumentLiveBlock (projected scene, zero sentinels), and wrong/no-host denial!
        const collabResolver = new DocumentCollaborationResolver();
        vi.spyOn(collabResolver as unknown as { GetUserFromPayload: () => UserInfo }, 'GetUserFromPayload').mockReturnValue(OWNER_USER);
        vi.spyOn(
            collabResolver as unknown as { CheckAPIKeyScopeAuthorization: () => Promise<void> },
            'CheckAPIKeyScopeAuthorization',
        ).mockResolvedValue(undefined);
        vi.spyOn(
            collabResolver as unknown as { resolveProvider: () => IMetadataProvider },
            'resolveProvider',
        ).mockReturnValue(serverProvider);

        const mockCtx = { userPayload: { email: OWNER_USER.Email } } as unknown as AppContext;

        // 1. FreezeDocumentLiveBlock produces a scene passing VerifyProtectedFrozenBlockSpec (aligned root allowlist!)
        const resolverFreeze = await collabResolver.FreezeDocumentLiveBlock(
            JSON.stringify({
                BlockID: 'resolver-wf-blk',
                Kind: 'Artifact',
                Mode: 'Live',
                ArtifactID: wfId,
                ArtifactType: 'Workflow',
                EmbedMode: 'Link',
            }),
            true,
            mockCtx,
            ARTIFACT_ID,
        );
        expect(resolverFreeze.Success).toBe(true);
        expect(resolverFreeze.UpdatedSpecJSON).toBeTruthy();
        expect(resolverFreeze.UpdatedSpecJSON!).toContain('Motion Intake');
        expect(resolverFreeze.UpdatedSpecJSON!).not.toContain('SENTINEL_SERVER_');

        // 2. VerifyFrozenBlockSnapshot succeeds with matching host, fails with wrong host / missing host / tampered PageID
        const verifyOk = await collabResolver.VerifyFrozenBlockSnapshot(resolverFreeze.UpdatedSpecJSON!, ARTIFACT_ID, mockCtx);
        expect(verifyOk.Valid).toBe(true);
        expect(verifyOk.SnapshotVerified).toBe(true);

        const verifyWrongHost = await collabResolver.VerifyFrozenBlockSnapshot(
            resolverFreeze.UpdatedSpecJSON!,
            '99999999-9999-4999-8999-999999999999',
            mockCtx,
        );
        expect(verifyWrongHost.Valid).toBe(false);
        expect(verifyWrongHost.SnapshotVerified).toBe(false);

        const verifyNoHost = await collabResolver.VerifyFrozenBlockSnapshot(resolverFreeze.UpdatedSpecJSON!, '', mockCtx);
        expect(verifyNoHost.Valid).toBe(false);

        // 3. ExecuteDocumentLiveBlock for LIVE Workflow returns projected closed scene with ZERO sentinels (F-5)
        const liveExec = await collabResolver.ExecuteDocumentLiveBlock(
            JSON.stringify({
                BlockID: 'resolver-live-wf',
                Kind: 'Artifact',
                Mode: 'Live',
                ArtifactID: wfId,
                ArtifactType: 'Workflow',
                PageID: 'flow',
                EmbedMode: 'Link',
            }),
            mockCtx,
            ARTIFACT_ID,
        );
        expect(liveExec.Success).toBe(true);
        expect(liveExec.ResultJSON).toContain('Motion Intake');
        expect(liveExec.ResultJSON).not.toContain('SENTINEL_SERVER_');

        // 3b. ExecuteDocumentLiveBlock for frozen block with the CORRECT host succeeds (PR1-M06 F-1)
        const frozenCorrectHostExec = await collabResolver.ExecuteDocumentLiveBlock(
            resolverFreeze.UpdatedSpecJSON!,
            mockCtx,
            ARTIFACT_ID,
        );
        expect(frozenCorrectHostExec.Success).toBe(true);
        expect(frozenCorrectHostExec.AccessDenied).not.toBe(true);
        expect(frozenCorrectHostExec.ResultJSON).toContain("Motion Intake");
        expect(frozenCorrectHostExec.ResultJSON).not.toContain("SENTINEL_SERVER_");

        // 4. ExecuteDocumentLiveBlock for frozen block with wrong host or no host fails closed
        const frozenWrongHostExec = await collabResolver.ExecuteDocumentLiveBlock(
            resolverFreeze.UpdatedSpecJSON!,
            mockCtx,
            '99999999-9999-4999-8999-999999999999',
        );
        expect(frozenWrongHostExec.Success).toBe(false);
        expect(frozenWrongHostExec.AccessDenied).toBe(true);

        const frozenNoHostExec = await collabResolver.ExecuteDocumentLiveBlock(resolverFreeze.UpdatedSpecJSON!, mockCtx, '');
        expect(frozenNoHostExec.Success).toBe(false);
        expect(frozenNoHostExec.AccessDenied).toBe(true);

        // 5. Sheet EmbeddedArtifacts with Kind:'EmbeddedArtifact' validation passes against Artifact-signed snapshot (F-2)
        const frozenSpecObj = JSON.parse(resolverFreeze.UpdatedSpecJSON!) as {
            BlockID: string;
            ArtifactID: string;
            VersionID: string;
            PageID: string;
            FrozenSnapshot: FrozenBlockSnapshot;
        };
        const wb = SpreadsheetEngine.Instance.CreateEmptyWorkbook('ICF Guest Share Sheet');
        wb.Worksheets[0].EmbeddedArtifacts.push({
            EmbedID: frozenSpecObj.BlockID,
            Title: 'ICF Board Motion Review',
            ArtifactID: frozenSpecObj.ArtifactID,
            ArtifactVersionID: frozenSpecObj.VersionID,
            VersionID: frozenSpecObj.VersionID,
            Mode: 'Frozen',
            ArtifactTypeName: 'Workflow',
            AnchorCell: 'F2',
            WidthPx: 480,
            HeightPx: 300,
            AllowInlineEdit: false,
            PageID: frozenSpecObj.PageID,
            EmbedMode: 'Link',
            DisplayMode: 'snapshot',
            FrozenSnapshot: frozenSpecObj.FrozenSnapshot,
        });
        const guestInspect = InspectFrozenGuestShareContent(
            SpreadsheetEngine.Instance.SerializeWorkbook(wb),
            null,
            null,
            ARTIFACT_ID,
        );
        expect(guestInspect.UnfrozenReason).toBeNull();
        expect(
            guestInspect.FrozenProvenance.some(
                (p) =>
                    p.TargetType === 'EmbeddedArtifact' &&
                    p.TargetID === frozenSpecObj.BlockID &&
                    p.SnapshotVerified === true,
            ),
        ).toBe(true);
    });
});
