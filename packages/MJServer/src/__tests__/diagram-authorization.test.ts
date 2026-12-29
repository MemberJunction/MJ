import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
import {
    BuildBlockIdentityBinding,
    ComputeFrozenSnapshotHash,
    type FrozenBlockSnapshot,
    type FrozenSnapshotIdentityBinding,
} from '@memberjunction/artifacts-core';
import { NormalizeUUID } from '@memberjunction/global';
import { ExportDiagramToJson, type DiagramDocument } from '@memberjunction/diagram-core';
import { ArtifactCollaborationServer } from '../collaboration/ArtifactCollaborationServer.js';
import { DocumentCollaborationResolver } from '../resolvers/DocumentCollaborationResolver.js';
import type { AppContext } from '../types.js';
import {
    AuthorizeVisualReviewAction,
    BuildSafeVisualMentionContext,
    DecodeAndVerifyDiagramDocBlockAnchor,
    EncodeDiagramDocBlockAnchor,
    FROZEN_SCENE_CARD_MASK_LABEL,
    MAX_DOC_BLOCK_ANCHOR_KEY_CHARS,
    ValidateWorkflowVisualOnlySuggestion,
    VerifyProtectedFrozenBlockSpec,
    type SelectorAwareDocumentBlockSpec,
} from '../resolvers/diagram-review.js';
import {
    FindUnfrozenLiveContentReason,
    InspectFrozenGuestShareContent,
    IsGuestShareSupportedArtifactType,
    SAFE_GUEST_SHARE_DRIVER_CLASSES,
} from '../operations/ArtifactGuestShareServerOperations.js';

vi.mock('../config.js', () => ({ configInfo: { apiBasePath: '/', cors: { allowedOrigins: ['*'] } } }));
vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    const names = ['Resolver', 'Query', 'Mutation', 'Subscription', 'Arg', 'Args', 'ArgsType', 'Ctx', 'Root', 'Info', 'Field', 'FieldResolver', 'ObjectType', 'InputType', 'InterfaceType', 'Authorized', 'UseMiddleware', 'Extensions', 'Directive', 'PubSub'];
    return { ...Object.fromEntries(names.map((n) => [n, noop])), Float: class {}, Int: class {}, ID: class {}, PubSubEngine: class {}, AuthenticationError: class extends Error {}, AuthorizationError: class extends Error {}, registerEnumType: () => undefined, createUnionType: () => class {} };
});

const SIGNING_SECRET = 'icf-auth-test-frozen-block-secret-at-least-32-bytes!!';
const ARTIFACT_ID = 'cc330000-3333-4333-8333-333333333333';
const HOST_ARTIFACT_ID = 'dd440000-4444-4444-8444-444444444444';
const VERSION_ID = 'ee550000-5555-4555-8555-555555555555';

const claireOwner = Object.assign(new UserInfo(), { ID: '33330000-0000-4000-8000-000000000001', Name: 'Claire Dubois', IsActive: true });
const commentOnlyReader = Object.assign(new UserInfo(), { ID: '33330000-0000-4000-8000-000000000002', Name: 'ICF Reviewer', IsActive: true });
const revokedUser = Object.assign(new UserInfo(), { ID: '33330000-0000-4000-8000-000000000003', Name: 'Former Member', IsActive: true });
const magicLinkGuest = Object.assign(new UserInfo(), { ID: '33330000-0000-4000-8000-000000000004', Name: 'Guest Viewer', IsActive: true, IsMagicLinkAnonymous: true });

function makeIcfDiagram(): DiagramDocument {
    return {
        SchemaVersion: 2, ID: 'icf-board-motion', Title: 'ICF Board Motion Disposition',
        Pages: [{ ID: 'page-board', Name: 'Board Motion', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-board', Name: 'Default', Order: 0, Visible: true, Locked: false }],
        Nodes: [
            {
                ID: 'n-motion', Kind: 'start-end', Label: 'Motion Intake', Position: { X: 80, Y: 40 }, Size: { Width: 200, Height: 60 },
                Ports: [], PageID: 'page-board', LayerID: 'layer-1',
                Card: { Kind: 'EntityView', ViewID: 'v-icf-1', EntityName: 'ICF Motions', Display: 'kpi' },
                Data: { internalBudgetSentinel: 'DO_NOT_LEAK_KPI_999' },
            },
            { ID: 'n-disposition', Kind: 'decision', Label: 'Committee Disposition', Position: { X: 80, Y: 180 }, Size: { Width: 200, Height: 60 }, Ports: [], PageID: 'page-board', LayerID: 'layer-1' },
        ],
        Edges: [{ ID: 'e-1', SourceNodeID: 'n-motion', TargetNodeID: 'n-disposition', Label: 'Review', PageID: 'page-board', LayerID: 'layer-1' }],
        Groups: [],
    };
}

function makeIcfWorkflowDraft() {
    return {
        SchemaVersion: 1, Kind: 'Flow', Revision: 2,
        Agent: { Name: 'ICF Standards Review', TypeConfiguration: '{"internalSentinel":"SECRET_TYPE_CONFIG_VALUE"}' },
        Base: {},
        StepsByID: {
            'step-intake': { Name: 'Evidence Register', StepType: 'Human', StartingStep: true, PromptText: 'SECRET_PROMPT_TEXT_SENTINEL', ActionInputMapping: 'SECRET_ACTION_INPUT_SENTINEL' },
            'step-check': { Name: 'Provenance Check', StepType: 'Decision', StartingStep: false },
        },
        PathsByID: { 'path-1': { OriginStepID: 'step-intake', DestinationStepID: 'step-check', Priority: 0, Sequence: 0 } },
        TriggersByID: {}, ActionsByID: {}, PromptsByID: {}, SubAgentsByID: {}, Notifications: null, FixtureRefsByStepID: {},
    };
}

describe('PR1-S29: Visual review authorization, DocBlock anchors, safe mention framing, resolver review/embeds, and guest denial', () => {
    const mockProvider = {
        RunView: (async (_req: RunViewParams) => ({ Success: true, Results: [{ ID: ARTIFACT_ID, Type: 'Diagram' }] })) as IRunViewProvider['RunView'],
    } as unknown as IMetadataProvider;

    beforeEach(() => {
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(async (_p, artId, u) => {
            if (u.ID === claireOwner.ID) return { ArtifactID: artId, CanRead: true, CanEdit: true, CanDelete: true, CanShare: true, Source: 'Owner', Reason: 'Owner' };
            if (u.ID === commentOnlyReader.ID) return { ArtifactID: artId, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false, Source: 'DirectShare', Reason: 'Commenter' };
            return { ArtifactID: artId, CanRead: false, CanEdit: false, CanDelete: false, CanShare: false, Source: 'Denied', Reason: 'Access revoked' };
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('encodes escaped length-prefixed DocBlock anchors <=255 chars and verified SHA-256 digests when >255 chars', () => {
        const shortAnchor = EncodeDiagramDocBlockAnchor({ Domain: 'diagram', PageID: 'page:pipe|1', Kind: 'node', ElementID: 'node:with|delimiters', Quote: 'Motion Intake' });
        expect(shortAnchor.AnchorType).toBe('DocBlock');
        expect(shortAnchor.UsedDigest).toBe(false);
        expect(shortAnchor.AnchorKey.length).toBeLessThanOrEqual(MAX_DOC_BLOCK_ANCHOR_KEY_CHARS);
        expect(DecodeAndVerifyDiagramDocBlockAnchor(shortAnchor.AnchorKey, shortAnchor.AnchorMetadata)).toEqual({
            Domain: 'diagram', PageID: 'page:pipe|1', Kind: 'node', ElementID: 'node:with|delimiters', Quote: 'Motion Intake',
        });

        const longElementId = 'icf-elem-' + 'a'.repeat(280);
        const longAnchor = EncodeDiagramDocBlockAnchor({ Domain: 'diagram', PageID: 'page-board', Kind: 'node', ElementID: longElementId });
        expect(longAnchor.UsedDigest).toBe(true);
        expect(longAnchor.AnchorKey.startsWith('dig:sha256:')).toBe(true);
        expect(DecodeAndVerifyDiagramDocBlockAnchor(longAnchor.AnchorKey, longAnchor.AnchorMetadata)?.ElementID).toBe(longElementId);
        expect(DecodeAndVerifyDiagramDocBlockAnchor(longAnchor.AnchorKey, longAnchor.AnchorMetadata.replace(longElementId, 'tampered'))).toBeNull();

        const canvasAnchor = EncodeDiagramDocBlockAnchor({ Domain: 'workflow', PageID: 'flow', Kind: 'canvas', Point: { X: 245.5, Y: 112.25 } });
        expect(DecodeAndVerifyDiagramDocBlockAnchor(canvasAnchor.AnchorKey, canvasAnchor.AnchorMetadata)?.Point).toEqual({ X: 245.5, Y: 112.25 });
    });

    it('enforces thread, proposal, resolve, and review authorization across owner, commenter, revoked user, guest, foreign thread, and resolver ReviewArtifactSuggestion', async () => {
        expect((await AuthorizeVisualReviewAction({ Provider: mockProvider, User: commentOnlyReader, ArtifactID: ARTIFACT_ID, Action: 'comment' })).Allowed).toBe(true);
        expect((await AuthorizeVisualReviewAction({ Provider: mockProvider, User: commentOnlyReader, ArtifactID: ARTIFACT_ID, Action: 'propose' })).Allowed).toBe(true);
        expect((await AuthorizeVisualReviewAction({ Provider: mockProvider, User: commentOnlyReader, ArtifactID: ARTIFACT_ID, Action: 'resolve-thread', ThreadAuthorUserID: commentOnlyReader.ID })).Allowed).toBe(true);
        expect((await AuthorizeVisualReviewAction({ Provider: mockProvider, User: commentOnlyReader, ArtifactID: ARTIFACT_ID, Action: 'resolve-thread', ThreadAuthorUserID: claireOwner.ID })).Allowed).toBe(false);
        expect((await AuthorizeVisualReviewAction({ Provider: mockProvider, User: commentOnlyReader, ArtifactID: ARTIFACT_ID, Action: 'review-suggestion' })).Allowed).toBe(false);
        expect((await AuthorizeVisualReviewAction({ Provider: mockProvider, User: revokedUser, ArtifactID: ARTIFACT_ID, Action: 'comment' })).Allowed).toBe(false);
        expect((await AuthorizeVisualReviewAction({ Provider: mockProvider, User: magicLinkGuest, ArtifactID: ARTIFACT_ID, Action: 'read-threads' })).Allowed).toBe(false);
        expect((await AuthorizeVisualReviewAction({ Provider: mockProvider, User: claireOwner, ArtifactID: ARTIFACT_ID, Action: 'comment', ThreadOwnerArtifactID: '99990000-9999-4999-8999-999999999999' })).Allowed).toBe(false);

        // Exercise DocumentCollaborationResolver.ReviewArtifactSuggestion for revoked user, comment-only user, and authorized owner delegation to ACS
        const resolver = new DocumentCollaborationResolver();
        vi.spyOn(resolver as unknown as { CheckAPIKeyScopeAuthorization: () => Promise<void> }, 'CheckAPIKeyScopeAuthorization').mockResolvedValue(undefined);
        vi.spyOn(resolver as unknown as { resolveProvider: () => IMetadataProvider }, 'resolveProvider').mockReturnValue(mockProvider);
        vi.spyOn(resolver as unknown as { GetUserFromPayload: (p: { userRecord: UserInfo }) => UserInfo }, 'GetUserFromPayload').mockImplementation((p) => p.userRecord);

        const makeCtx = (u: UserInfo) => ({ userPayload: { userRecord: u } }) as unknown as AppContext;
        const revokedReview = await resolver.ReviewArtifactSuggestion(ARTIFACT_ID, 'sugg-1', 'accept', makeCtx(revokedUser));
        expect(revokedReview.Success).toBe(false);
        const commenterReview = await resolver.ReviewArtifactSuggestion(ARTIFACT_ID, 'sugg-1', 'accept', makeCtx(commentOnlyReader));
        expect(commenterReview.Success).toBe(false);

        const acsSpy = vi.spyOn(ArtifactCollaborationServer.Instance, 'ApplyServerReviewTransaction').mockResolvedValue({
            Success: true, Status: 'Accepted', VersionID: VERSION_ID, VersionNumber: 2,
        });
        const ownerReview = await resolver.ReviewArtifactSuggestion(ARTIFACT_ID, 'sugg-1', 'accept', makeCtx(claireOwner), 'rev-hash', ExportDiagramToJson(makeIcfDiagram(), false));
        expect(ownerReview.Success).toBe(true);
        expect(ownerReview.Status).toBe('Accepted');
        expect(acsSpy).toHaveBeenCalledTimes(1);
    });

    it('frames Diagram and Workflow mentions safely without leaking raw draft prompts, action mappings, or opaque KPI data', () => {
        const diagCtx = BuildSafeVisualMentionContext({
            RoomKind: 'diagram', CurrentContent: ExportDiagramToJson(makeIcfDiagram(), false),
            Anchor: { Domain: 'diagram', PageID: 'page-board', Kind: 'node', ElementID: 'n-motion' }, AnchorQuote: 'Motion Intake',
        })!;
        expect(diagCtx).toContain('Motion Intake');
        expect(diagCtx).toContain('Committee Disposition');
        expect(diagCtx).not.toContain('DO_NOT_LEAK_KPI_999');

        const wfCtx = BuildSafeVisualMentionContext({
            RoomKind: 'workflow', CurrentContent: JSON.stringify(makeIcfWorkflowDraft()),
            Anchor: { Domain: 'workflow', PageID: 'flow', Kind: 'node', ElementID: 'step-intake' },
        })!;
        expect(wfCtx).toContain('Evidence Register');
        expect(wfCtx).not.toContain('SECRET_PROMPT_TEXT_SENTINEL');
        expect(wfCtx).not.toContain('SECRET_ACTION_INPUT_SENTINEL');
        expect(wfCtx).not.toContain('SECRET_TYPE_CONFIG_VALUE');

        const baseWf = makeIcfWorkflowDraft();
        const execMutated = structuredClone(baseWf);
        execMutated.StepsByID['step-intake'].Name = 'Hacked Executable Step';
        expect(ValidateWorkflowVisualOnlySuggestion(JSON.stringify(baseWf), JSON.stringify(execMutated)).Valid).toBe(false);
    });

    it('verifies host-bound protected frozen block selectors and keeps Diagram/Workflow closed to external guests', () => {
        const scene = {
            SceneSchema: 1, SourceType: 'Diagram', SourceArtifactID: ARTIFACT_ID, SourceVersionID: VERSION_ID,
            PageID: 'page-board', Title: 'ICF Board Motion Disposition', Cards: [{ ID: 'c1', Label: FROZEN_SCENE_CARD_MASK_LABEL }],
        };
        const spec: SelectorAwareDocumentBlockSpec = {
            BlockID: 'blk-icf-1', Kind: 'Artifact', Mode: 'Frozen', ArtifactID: ARTIFACT_ID, VersionID: VERSION_ID, PageID: 'page-board',
        };
        const snapBody: Omit<FrozenBlockSnapshot, 'SnapshotContentHash'> = {
            FrozenAt: '2026-12-28T00:00:00.000Z', FrozenByUserID: claireOwner.ID, FrozenByUserName: 'Claire Dubois',
            Columns: [], Rows: [], TotalRowCount: 0, ArtifactContentSnapshot: JSON.stringify(scene), ArtifactTypeSnapshot: 'Diagram',
            SecurityWarningAcknowledged: true, Binding: BuildBlockIdentityBinding(spec, HOST_ARTIFACT_ID),
        };
        const signedSpec: SelectorAwareDocumentBlockSpec = { ...spec, FrozenSnapshot: { ...snapBody, SnapshotContentHash: ComputeFrozenSnapshotHash(snapBody, SIGNING_SECRET) } };

        expect(VerifyProtectedFrozenBlockSpec({ Spec: signedSpec, HostArtifactID: HOST_ARTIFACT_ID, SigningSecret: SIGNING_SECRET }).Valid).toBe(true);
        expect(VerifyProtectedFrozenBlockSpec({ Spec: signedSpec, HostArtifactID: '77770000-7777-4777-8777-777777777777', SigningSecret: SIGNING_SECRET }).Valid).toBe(false);
        expect(VerifyProtectedFrozenBlockSpec({ Spec: { ...signedSpec, VersionID: '88880000-8888-4888-8888-888888888888' }, HostArtifactID: HOST_ARTIFACT_ID, SigningSecret: SIGNING_SECRET }).Valid).toBe(false);
        expect(VerifyProtectedFrozenBlockSpec({ Spec: { ...signedSpec, PageID: 'page-other' }, HostArtifactID: HOST_ARTIFACT_ID, SigningSecret: SIGNING_SECRET }).Valid).toBe(false);

        expect(SAFE_GUEST_SHARE_DRIVER_CLASSES.has('DiagramArtifactViewerPlugin')).toBe(false);
        expect(SAFE_GUEST_SHARE_DRIVER_CLASSES.has('WorkflowArtifactViewerPlugin')).toBe(false);
        expect(IsGuestShareSupportedArtifactType('Diagram', 'JsonArtifactViewerPlugin', 'Text')).not.toBeNull();
        expect(IsGuestShareSupportedArtifactType('Workflow', 'JsonArtifactViewerPlugin', 'Text')).not.toBeNull();

        const guestWorkbookWithRawWorkflow = JSON.stringify({
            Worksheets: [{ Name: 'Sheet1', EmbeddedArtifacts: [{ EmbedID: 'emb-wf-1', Title: 'Nested Flow', Mode: 'Frozen', InlineContentJSON: JSON.stringify(makeIcfWorkflowDraft()) }] }],
        });
        expect(FindUnfrozenLiveContentReason(guestWorkbookWithRawWorkflow, null, 'Text', 0, HOST_ARTIFACT_ID)).toMatch(/raw unprojected Workflow/i);
    });

    it('enforces protected scene allowlist, card masks, forbidden keys, selector parity, and fail-closed verification for validly signed spreadsheet EmbeddedArtifacts (Cycle 5 Repair F-2)', () => {
        const prevSecret = process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
        process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = SIGNING_SECRET;
        try {
            const makeSignedWorkbook = (options: {
                ScenePayload: Record<string, unknown>;
                ArtifactTypeSnapshot?: string;
                OuterVersionID?: string;
                OuterPageID?: string;
                Columns?: Array<{ Name: string; DisplayName: string }>;
                Rows?: Array<Record<string, unknown>>;
                TotalRowCount?: number;
                ExtraTitlePadding?: string;
            }): string => {
                const embedId = 'emb-icf-diag-1';
                const binding: FrozenSnapshotIdentityBinding = {
                    ArtifactID: NormalizeUUID(HOST_ARTIFACT_ID),
                    BlockID: embedId,
                    Kind: 'EmbeddedArtifact',
                    SourceTargetID: NormalizeUUID(ARTIFACT_ID),
                };
                const snapBody: Omit<FrozenBlockSnapshot, 'SnapshotContentHash'> = {
                    FrozenAt: '2026-12-28T00:00:00.000Z',
                    FrozenByUserID: claireOwner.ID,
                    FrozenByUserName: 'Claire Dubois',
                    Columns: options.Columns ?? [],
                    Rows: options.Rows ?? [],
                    TotalRowCount: options.TotalRowCount ?? 0,
                    ArtifactContentSnapshot: JSON.stringify(options.ScenePayload),
                    ...(options.ArtifactTypeSnapshot ? { ArtifactTypeSnapshot: options.ArtifactTypeSnapshot } : {}),
                    SecurityWarningAcknowledged: true,
                    Binding: binding,
                };
                const signedSnapshot: FrozenBlockSnapshot = {
                    ...snapBody,
                    SnapshotContentHash: ComputeFrozenSnapshotHash(snapBody, SIGNING_SECRET),
                };
                return JSON.stringify({
                    WorkbookID: 'wb-icf-guest-share',
                    Worksheets: [
                        {
                            SheetID: 'sheet-1',
                            Name: 'ICF Board Summary',
                            Cells: {},
                            EmbeddedArtifacts: [
                                {
                                    EmbedID: embedId,
                                    ArtifactID: ARTIFACT_ID,
                                    Title: options.ExtraTitlePadding ?? 'ICF Board Motion Diagram',
                                    Mode: 'Frozen',
                                    ...(options.OuterVersionID !== undefined ? { VersionID: options.OuterVersionID } : {}),
                                    ...(options.OuterPageID !== undefined ? { PageID: options.OuterPageID } : {}),
                                    FrozenSnapshot: signedSnapshot,
                                },
                            ],
                        },
                    ],
                });
            };

            const validScene = {
                SceneSchema: 1,
                SourceType: 'Diagram',
                SourceArtifactID: ARTIFACT_ID,
                SourceVersionID: VERSION_ID,
                PageID: 'page-board',
                Title: 'ICF Board Motion Disposition',
                Cards: [{ ID: 'c1', Label: FROZEN_SCENE_CARD_MASK_LABEL }],
            };

            // 1. Validly signed protected Diagram embed with matching outer VersionID & PageID succeeds
            const validWb = makeSignedWorkbook({
                ScenePayload: validScene,
                ArtifactTypeSnapshot: 'Diagram',
                OuterVersionID: VERSION_ID,
                OuterPageID: 'page-board',
            });
            const validInspection = InspectFrozenGuestShareContent(validWb, '{}', 'Text', HOST_ARTIFACT_ID);
            expect(validInspection.UnfrozenReason).toBeNull();
            expect(validInspection.FrozenProvenance).toHaveLength(1);
            expect(validInspection.FrozenProvenance[0].TargetType).toBe('EmbeddedArtifact');
            expect(validInspection.FrozenProvenance[0].SnapshotVerified).toBe(true);

            // 2. Validly signed embed whose outer PageID does NOT match the signed scene PageID -> REJECTED
            const mismatchedPageWb = makeSignedWorkbook({
                ScenePayload: validScene,
                ArtifactTypeSnapshot: 'Diagram',
                OuterVersionID: VERSION_ID,
                OuterPageID: 'page-tampered',
            });
            expect(FindUnfrozenLiveContentReason(mismatchedPageWb, '{}', 'Text', 0, HOST_ARTIFACT_ID)).toMatch(/PageID/i);

            // 3. Validly signed embed whose outer VersionID does NOT match the signed scene SourceVersionID -> REJECTED
            const mismatchedVersionWb = makeSignedWorkbook({
                ScenePayload: validScene,
                ArtifactTypeSnapshot: 'Diagram',
                OuterVersionID: '88880000-8888-4888-8888-888888888888',
                OuterPageID: 'page-board',
            });
            expect(FindUnfrozenLiveContentReason(mismatchedVersionWb, '{}', 'Text', 0, HOST_ARTIFACT_ID)).toMatch(/VersionID/i);

            // 4. Validly signed embed with unmasked card label -> REJECTED
            const unmaskedCardWb = makeSignedWorkbook({
                ScenePayload: { ...validScene, Cards: [{ ID: 'c1', Label: '$1,420,000 KPI Leak' }] },
                ArtifactTypeSnapshot: 'Diagram',
                OuterVersionID: VERSION_ID,
                OuterPageID: 'page-board',
            });
            expect(FindUnfrozenLiveContentReason(unmaskedCardWb, '{}', 'Text', 0, HOST_ARTIFACT_ID)).toMatch(/Restricted card/i);

            // 5. Validly signed embed containing forbidden sensitive key -> REJECTED
            const forbiddenKeyWb = makeSignedWorkbook({
                ScenePayload: { ...validScene, Nodes: [{ ID: 'n1', PromptText: 'LEAKED_PROMPT' }] },
                ArtifactTypeSnapshot: 'Diagram',
                OuterVersionID: VERSION_ID,
                OuterPageID: 'page-board',
            });
            expect(FindUnfrozenLiveContentReason(forbiddenKeyWb, '{}', 'Text', 0, HOST_ARTIFACT_ID)).toMatch(/PromptText/i);

            // 6. Validly signed embed containing unrecognized scene field -> REJECTED
            const extraFieldWb = makeSignedWorkbook({
                ScenePayload: { ...validScene, SneakyExtension: { leaked: true } },
                ArtifactTypeSnapshot: 'Diagram',
                OuterVersionID: VERSION_ID,
                OuterPageID: 'page-board',
            });
            expect(FindUnfrozenLiveContentReason(extraFieldWb, '{}', 'Text', 0, HOST_ARTIFACT_ID)).toMatch(/SneakyExtension/i);

            // 7. Validly signed non-protected spreadsheet embed (e.g. Markdown/Table) continues to pass
            const nonProtectedWb = makeSignedWorkbook({
                ScenePayload: { Summary: 'ICF Markdown Digest' },
                ArtifactTypeSnapshot: 'Markdown',
                Columns: [{ Name: 'Metric', DisplayName: 'Metric' }],
                Rows: [{ Metric: 'Cheese Flights' }],
                TotalRowCount: 1,
            });
            expect(FindUnfrozenLiveContentReason(nonProtectedWb, '{}', 'Text', 0, HOST_ARTIFACT_ID)).toBeNull();

            // 8. Fail-closed check: non-protected embed exceeding 512 KiB spec ceiling is rejected even though IsProtectedScene=false
            const oversizedNonProtectedWb = makeSignedWorkbook({
                ScenePayload: { Summary: 'X'.repeat(530 * 1024) },
                ArtifactTypeSnapshot: 'Markdown',
                Columns: [],
                Rows: [],
                TotalRowCount: 0,
            });
            expect(FindUnfrozenLiveContentReason(oversizedNonProtectedWb, '{}', 'Text', 0, HOST_ARTIFACT_ID)).toMatch(/ceiling/i);
        } finally {
            if (prevSecret === undefined) {
                delete process.env.MJ_FROZEN_BLOCK_HMAC_SECRET;
            } else {
                process.env.MJ_FROZEN_BLOCK_HMAC_SECRET = prevSecret;
            }
        }
    });
});
