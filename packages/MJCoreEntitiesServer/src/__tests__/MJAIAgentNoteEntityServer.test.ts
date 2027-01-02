/**
 * Unit tests for `MJAIAgentNoteEntityServer.server.ts` (D54):
 * - Server-only governance on `IsCanonical` until Wave 5 (`AI_AGENT_NOTE_CANON_PROMOTION_OPERATION`).
 * - Client writes to `IsCanonical`, `CanonApprovedByUserID`, and `CanonApprovedAt` are refused on
 *   create, update, `ReplayOnly`, `SkipAsyncValidation`, transaction variables, and nested client
 *   CRUD boundaries.
 * - Server-scoped promotion stamps `CanonApprovedByUserID` / `CanonApprovedAt`; demotion or status
 *   leaving `'Active'` clears both columns; re-activation outside scope never stamps approval.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    ServerOperationScopeManager,
    ValidationErrorType,
    type UserInfo,
} from '@memberjunction/core';
import {
    AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
    AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
    AIAgentNoteCanonMemberAdapter,
    type MJAIAgentNoteEntity,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';

const { vectorOps } = vi.hoisted(() => ({
    vectorOps: {
        added: [] as string[],
        addedNotes: [] as string[],
        addedRecords: [] as Array<Record<string, unknown>>,
        removed: [] as string[],
    },
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            EnsureLoaded: vi.fn(async () => undefined),
            AddOrUpdateSingleNoteEmbedding: vi.fn((note: Record<string, unknown> & { ID: string; Note?: string | null }) => {
                vectorOps.added.push(note.ID);
                vectorOps.addedNotes.push(note.Note ?? '');
                vectorOps.addedRecords.push({ ...note });
            }),
            RemoveSingleNoteEmbedding: vi.fn((id: string) => {
                vectorOps.removed.push(id);
            }),
        },
    },
}));

vi.mock('../custom/util', () => ({
    EmbedTextLocalHelper: vi.fn(async () => ({ vector: [1, 0], modelID: 'local-embed' })),
    IsLocalEmbeddingStaleHelper: vi.fn(async () => false),
}));

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    const core = await import('@memberjunction/core');

    class MockMJAIAgentNoteEntity {
        public ID = 'note-1';
        public Note = 'Always cite query IDs';
        public Status: MJAIAgentNoteEntity['Status'] = 'Active';
        public IsCanonical = false;
        public CanonApprovedByUserID: string | null = null;
        public CanonApprovedAt: Date | null = null;
        public OriginProposalID: string | null = null;
        public EmbeddingVector: string | null = '[1,0]';
        public EmbeddingVectorBinary: string | null = null;
        public EmbeddingModelID: string | null = 'local-embed';
        public IsSaved = false;
        public ContextCurrentUser: UserInfo | undefined;
        public TransactionGroup?: { Variables: Array<{ EntityObject: object; Type: string; FieldName: string }> };
        public FieldState: Record<string, { Dirty: boolean; OldValue: unknown; NotLoaded?: boolean }> = {};
        public SaveCalls = 0;
        public ResultHistory: Array<InstanceType<typeof core.BaseEntityResult>> = [];

        public GetFieldByName(name: string): { Dirty: boolean; OldValue: unknown; NotLoaded?: boolean } | undefined {
            return this.FieldState[name];
        }

        public async GenerateEmbeddingByFieldName(): Promise<boolean> {
            return true;
        }

        public async ValidateAsync(): Promise<InstanceType<typeof core.ValidationResult>> {
            const r = new core.ValidationResult();
            r.Success = true;
            return r;
        }

        public async Save(options?: { ReplayOnly?: boolean; SkipAsyncValidation?: boolean }): Promise<boolean> {
            if (!options?.ReplayOnly && !options?.SkipAsyncValidation) {
                const v = await this.ValidateAsync();
                if (!v.Success) {
                    const res = new core.BaseEntityResult();
                    res.Success = false;
                    res.Message = v.Errors.map((e) => e.Message).join('; ');
                    this.RegisterResultHistoryEntry(res);
                    return false;
                }
            }
            this.SaveCalls++;
            return true;
        }

        public async Delete(): Promise<boolean> {
            return true;
        }

        public RegisterResultHistoryEntry(result: InstanceType<typeof core.BaseEntityResult>): void {
            this.ResultHistory.push(result);
        }

        public get LatestResult(): InstanceType<typeof core.BaseEntityResult> | undefined {
            return this.ResultHistory[this.ResultHistory.length - 1];
        }
    }

    return {
        ...actual,
        MJAIAgentNoteEntity: MockMJAIAgentNoteEntity,
    };
});

import {
    AGENT_NOTE_CANON_MATERIAL_FIELDS,
    IsInAgentNoteCanonPromotionScope,
    MJAIAgentNoteEntityServer,
} from '../custom/MJAIAgentNoteEntityServer.server';

interface MockNoteInternals {
    FieldState: Record<string, { Dirty: boolean; OldValue: unknown; NotLoaded?: boolean }>;
    SaveCalls: number;
    TransactionGroup?: { Variables: Array<{ EntityObject: object; Type: string; FieldName: string }> };
    IsSaved: boolean;
    ContextCurrentUser: UserInfo | undefined;
}

function asInternals(note: MJAIAgentNoteEntityServer): MockNoteInternals {
    return note as unknown as MockNoteInternals;
}

function makeUser(id: string): UserInfo {
    return {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        Type: 'User',
        UserRoles: [],
    } as unknown as UserInfo;
}

const steward = makeUser('user-steward-1');
const regularUser = makeUser('user-regular-1');

function makeNote(overrides: Partial<{
    IsSaved: boolean;
    Status: MJAIAgentNoteEntity['Status'];
    IsCanonical: boolean;
    CanonApprovedByUserID: string | null;
    CanonApprovedAt: Date | null;
    User: UserInfo | undefined;
    FieldState: Record<string, { Dirty: boolean; OldValue: unknown; NotLoaded?: boolean }>;
}> = {}): MJAIAgentNoteEntityServer {
    const note = new MJAIAgentNoteEntityServer();
    const internals = asInternals(note);
    internals.IsSaved = overrides.IsSaved ?? false;
    internals.ContextCurrentUser = overrides.User !== undefined ? overrides.User : regularUser;
    note.Status = overrides.Status ?? 'Active';
    note.IsCanonical = overrides.IsCanonical ?? false;
    note.CanonApprovedByUserID = overrides.CanonApprovedByUserID ?? null;
    note.CanonApprovedAt = overrides.CanonApprovedAt ?? null;
    if (overrides.FieldState) {
        internals.FieldState = overrides.FieldState;
    }
    return note;
}

function inPromotionScope<T>(user: UserInfo, fn: () => T): T {
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
            source: 'ServerEngine',
            allowedEntities: ['MJ: AI Agent Notes'],
            userId: user.ID,
        },
        fn,
    );
}

beforeEach(() => {
    vectorOps.added.length = 0;
    vectorOps.removed.length = 0;
});

describe('MJAIAgentNoteEntityServer — D54 server-only Canon governance', () => {
    it('allows normal client create and update of non-canonical notes', async () => {
        const note = makeNote({ IsSaved: false, IsCanonical: false, User: regularUser });
        expect(await note.Save()).toBe(true);
        expect(asInternals(note).SaveCalls).toBe(1);
        expect(note.CanonApprovedByUserID).toBeNull();
        expect(note.CanonApprovedAt).toBeNull();
    });

    it('refuses client create setting IsCanonical = true on ValidateAsync, Save, SkipAsyncValidation, and ReplayOnly', async () => {
        const note1 = makeNote({ IsSaved: false, IsCanonical: true, User: regularUser });
        const val = await note1.ValidateAsync();
        expect(val.Success).toBe(false);
        expect(val.Errors[0].Source).toBe('IsCanonical');
        expect(val.Errors[0].Type).toBe(ValidationErrorType.Failure);

        const note2 = makeNote({ IsSaved: false, IsCanonical: true, User: regularUser });
        expect(await note2.Save()).toBe(false);
        expect(asInternals(note2).SaveCalls).toBe(0);

        const note3 = makeNote({ IsSaved: false, IsCanonical: true, User: regularUser });
        expect(await note3.Save({ SkipAsyncValidation: true })).toBe(false);
        expect(asInternals(note3).SaveCalls).toBe(0);

        const note4 = makeNote({ IsSaved: false, IsCanonical: true, User: regularUser });
        expect(await note4.Save({ ReplayOnly: true })).toBe(false);
        expect(asInternals(note4).SaveCalls).toBe(0);
    });

    it('refuses client update promoting (false -> true) or demoting (true -> false) IsCanonical', async () => {
        const promote = makeNote({
            IsSaved: true,
            IsCanonical: true,
            User: regularUser,
            FieldState: {
                IsCanonical: { Dirty: true, OldValue: false },
                Status: { Dirty: false, OldValue: 'Active' },
            },
        });
        expect(await promote.Save()).toBe(false);
        expect(asInternals(promote).SaveCalls).toBe(0);

        const demote = makeNote({
            IsSaved: true,
            IsCanonical: false,
            CanonApprovedByUserID: steward.ID,
            CanonApprovedAt: new Date('2026-11-01T00:00:00Z'),
            User: regularUser,
            FieldState: {
                IsCanonical: { Dirty: true, OldValue: true },
                Status: { Dirty: false, OldValue: 'Active' },
            },
        });
        expect(await demote.Save()).toBe(false);
        expect(asInternals(demote).SaveCalls).toBe(0);
    });

    it('refuses client writes to CanonApprovedByUserID or CanonApprovedAt both outside and inside promotion scope', async () => {
        const forgedCreate = makeNote({
            IsSaved: false,
            IsCanonical: false,
            CanonApprovedByUserID: 'forged-user',
            User: regularUser,
        });
        expect(await forgedCreate.Save()).toBe(false);

        const forgedDateInsideScope = makeNote({
            IsSaved: false,
            IsCanonical: true,
            CanonApprovedAt: new Date('2030-01-01T00:00:00Z'),
            User: steward,
        });
        expect(await inPromotionScope(steward, () => forgedDateInsideScope.Save())).toBe(false);

        const forgedUpdateInsideScope = makeNote({
            IsSaved: true,
            IsCanonical: true,
            CanonApprovedByUserID: 'forged-user',
            User: steward,
            FieldState: {
                IsCanonical: { Dirty: false, OldValue: true },
                CanonApprovedByUserID: { Dirty: true, OldValue: steward.ID },
                Status: { Dirty: false, OldValue: 'Active' },
            },
        });
        expect(await inPromotionScope(steward, () => forgedUpdateInsideScope.Save())).toBe(false);
    });

    it('refuses transaction variables targeting IsCanonical, CanonApprovedByUserID, or CanonApprovedAt even inside scope', async () => {
        for (const fieldName of ['IsCanonical', 'CanonApprovedByUserID', 'CanonApprovedAt'] as const) {
            const note = makeNote({ IsSaved: false, IsCanonical: false, User: steward });
            asInternals(note).TransactionGroup = {
                Variables: [{ EntityObject: note, Type: 'Use', FieldName: fieldName }],
            };
            expect(await inPromotionScope(steward, () => note.Save())).toBe(false);
            expect(asInternals(note).SaveCalls).toBe(0);
        }
    });

    it('refuses promotion when masked by RunInClientCrudBoundary or under wrong entity/operation/user scope', async () => {
        const masked = makeNote({ IsSaved: false, IsCanonical: true, User: steward });
        const maskedSaved = await inPromotionScope(steward, () =>
            ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => masked.Save()),
        );
        expect(maskedSaved).toBe(false);
        expect(IsInAgentNoteCanonPromotionScope(steward)).toBe(false);

        const wrongEntity = makeNote({ IsSaved: false, IsCanonical: true, User: steward });
        const wrongEntitySaved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: Graph Concepts'],
                userId: steward.ID,
            },
            () => wrongEntity.Save(),
        );
        expect(wrongEntitySaved).toBe(false);

        const wrongUser = makeNote({ IsSaved: false, IsCanonical: true, User: regularUser });
        expect(await inPromotionScope(steward, () => wrongUser.Save())).toBe(false);
    });

    it('allows server-scoped promotion of Active notes and stamps CanonApprovedByUserID and CanonApprovedAt', async () => {
        const note = makeNote({ IsSaved: false, Status: 'Active', IsCanonical: true, User: steward });
        const saved = await inPromotionScope(steward, () => note.Save());
        expect(saved).toBe(true);
        expect(asInternals(note).SaveCalls).toBe(1);
        expect(note.CanonApprovedByUserID).toBe(steward.ID);
        expect(note.CanonApprovedAt).toBeInstanceOf(Date);

        // Also works with SkipAsyncValidation inside scope
        const skipped = makeNote({ IsSaved: false, Status: 'Active', IsCanonical: true, User: steward });
        expect(await inPromotionScope(steward, () => skipped.Save({ SkipAsyncValidation: true }))).toBe(true);
        expect(skipped.CanonApprovedByUserID).toBe(steward.ID);
        expect(skipped.CanonApprovedAt).toBeInstanceOf(Date);
    });

    it('clears CanonApprovedByUserID and CanonApprovedAt on server-scoped demotion (IsCanonical: true -> false)', async () => {
        const note = makeNote({
            IsSaved: true,
            Status: 'Active',
            IsCanonical: false,
            CanonApprovedByUserID: steward.ID,
            CanonApprovedAt: new Date('2026-11-01T00:00:00Z'),
            User: steward,
            FieldState: {
                IsCanonical: { Dirty: true, OldValue: true },
                Status: { Dirty: false, OldValue: 'Active' },
                CanonApprovedByUserID: { Dirty: false, OldValue: steward.ID },
                CanonApprovedAt: { Dirty: false, OldValue: new Date('2026-11-01T00:00:00Z') },
            },
        });
        expect(await inPromotionScope(steward, () => note.Save())).toBe(true);
        expect(note.CanonApprovedByUserID).toBeNull();
        expect(note.CanonApprovedAt).toBeNull();
    });

    it('clears CanonApprovedByUserID and CanonApprovedAt when Status leaves Active', async () => {
        for (const nextStatus of ['Archived', 'Revoked', 'Pending', 'Provisional'] as const) {
            const approvedAt = new Date('2026-11-01T00:00:00Z');
            const note = makeNote({
                IsSaved: true,
                Status: nextStatus,
                IsCanonical: true,
                CanonApprovedByUserID: steward.ID,
                CanonApprovedAt: approvedAt,
                User: regularUser,
                FieldState: {
                    IsCanonical: { Dirty: false, OldValue: true },
                    Status: { Dirty: true, OldValue: 'Active' },
                    CanonApprovedByUserID: { Dirty: false, OldValue: steward.ID },
                    CanonApprovedAt: { Dirty: false, OldValue: approvedAt },
                },
            });
            expect(await note.Save()).toBe(true);
            expect(note.CanonApprovedByUserID).toBeNull();
            expect(note.CanonApprovedAt).toBeNull();
        }
    });

    it('never stamps approval when a flagged note transitions back to Active outside promotion scope', async () => {
        const note = makeNote({
            IsSaved: true,
            Status: 'Active',
            IsCanonical: true,
            CanonApprovedByUserID: null,
            CanonApprovedAt: null,
            User: regularUser,
            FieldState: {
                IsCanonical: { Dirty: false, OldValue: true },
                Status: { Dirty: true, OldValue: 'Archived' },
                CanonApprovedByUserID: { Dirty: false, OldValue: null },
                CanonApprovedAt: { Dirty: false, OldValue: null },
            },
        });
        expect(await note.Save()).toBe(true);
        expect(note.CanonApprovedByUserID).toBeNull();
        expect(note.CanonApprovedAt).toBeNull();
    });

    it('preserves existing stamps when no material field changes (e.g. a Comments-only edit) on an already-canonical Active note', async () => {
        const approvedAt = new Date('2026-11-01T00:00:00Z');
        const note = makeNote({
            IsSaved: true,
            Status: 'Active',
            IsCanonical: true,
            CanonApprovedByUserID: steward.ID,
            CanonApprovedAt: approvedAt,
            User: regularUser,
            FieldState: {
                IsCanonical: { Dirty: false, OldValue: true },
                Status: { Dirty: false, OldValue: 'Active' },
                CanonApprovedByUserID: { Dirty: false, OldValue: steward.ID },
                CanonApprovedAt: { Dirty: false, OldValue: approvedAt },
                Comments: { Dirty: true, OldValue: null },
            },
        });
        expect(await note.Save()).toBe(true);
        expect(note.CanonApprovedByUserID).toBe(steward.ID);
        expect(note.CanonApprovedAt).toEqual(approvedAt);
    });

    it('Finding 69c: the material field list covers the note text, type, agent, user, company and every scope field', () => {
        expect([...AGENT_NOTE_CANON_MATERIAL_FIELDS].sort()).toEqual(
            ['AgentID', 'CompanyID', 'Note', 'PrimaryScopeEntityID', 'PrimaryScopeRecordID', 'SecondaryScopes', 'Type', 'UserID'].sort(),
        );
    });

    for (const materialField of AGENT_NOTE_CANON_MATERIAL_FIELDS) {
        it(`Finding 58: editing ${materialField} on an approved canonical note clears its approval stamps so it evaluates Proposed until re-approved`, async () => {
            const approvedAt = new Date('2026-11-01T00:00:00Z');
            const note = makeNote({
                IsSaved: true,
                Status: 'Active',
                IsCanonical: true,
                CanonApprovedByUserID: steward.ID,
                CanonApprovedAt: approvedAt,
                User: regularUser,
                FieldState: {
                    IsCanonical: { Dirty: false, OldValue: true },
                    Status: { Dirty: false, OldValue: 'Active' },
                    CanonApprovedByUserID: { Dirty: false, OldValue: steward.ID },
                    CanonApprovedAt: { Dirty: false, OldValue: approvedAt },
                    [materialField]: {
                        Dirty: true,
                        OldValue: materialField === 'UserID' ? regularUser.ID : 'previous',
                    },
                },
            });
            expect(await note.Save()).toBe(true);
            expect(note.CanonApprovedByUserID).toBeNull();
            expect(note.CanonApprovedAt).toBeNull();
            expect(note.IsCanonical).toBe(true);
            // Finding 69c: the adapter, not just the stamps, must read the edited note as no longer Approved.
            const evaluation = new AIAgentNoteCanonMemberAdapter().EvaluateSync({
                Status: note.Status,
                IsCanonical: note.IsCanonical,
                CanonApprovedByUserID: note.CanonApprovedByUserID,
                CanonApprovedAt: note.CanonApprovedAt,
            });
            expect(evaluation.State).toBe('Proposed');
        });
    }
});

describe('MJAIAgentNoteEntityServer — personal note ownership write/delete guards', () => {
    const ownerAdmin = {
        ID: 'user-owner-1',
        Name: 'Owner Admin',
        Email: 'owner@example.com',
        Type: 'Owner',
        UserRoles: [],
    } as unknown as UserInfo;

    it('refuses cross-user Save and ValidateAsync on another user personal note (including SkipAsyncValidation and ReplayOnly)', async () => {
        const otherOwnerId = 'aaaaaaaa-0000-4000-8000-000000000001';
        const note = makeNote({
            IsSaved: true,
            User: regularUser,
            FieldState: {
                UserID: { Dirty: false, OldValue: otherOwnerId },
                Note: { Dirty: true, OldValue: 'original' },
            },
        });
        note.UserID = otherOwnerId;

        const val = await note.ValidateAsync();
        expect(val.Success).toBe(false);
        expect(val.Errors[0].Source).toBe('UserID');

        expect(await note.Save({ SkipAsyncValidation: true })).toBe(false);
        expect(await note.Save({ ReplayOnly: true })).toBe(false);
        expect(asInternals(note).SaveCalls).toBe(0);
    });

    it('refuses creating a note assigned to another user by a non-exempt caller', async () => {
        const note = makeNote({ IsSaved: false, User: regularUser });
        note.UserID = 'aaaaaaaa-0000-4000-8000-000000000001';

        const val = await note.ValidateAsync();
        expect(val.Success).toBe(false);
        expect(await note.Save()).toBe(false);
    });

    it('refuses cross-user Delete of another user personal note and blocks in-memory UserID overwrite', async () => {
        const victimId = 'aaaaaaaa-0000-4000-8000-000000000001';
        const note = makeNote({
            IsSaved: true,
            User: regularUser,
            FieldState: {
                UserID: { Dirty: true, OldValue: victimId },
            },
        });
        note.UserID = regularUser.ID;

        expect(await note.Delete()).toBe(false);
    });

    it('allows Owner/admin to update and delete another user personal note and allows user to modify own note', async () => {
        const victimId = 'aaaaaaaa-0000-4000-8000-000000000001';
        const adminNote = makeNote({
            IsSaved: true,
            User: ownerAdmin,
            FieldState: { UserID: { Dirty: false, OldValue: victimId } },
        });
        adminNote.UserID = victimId;
        expect(await adminNote.Save()).toBe(true);
        expect(await adminNote.Delete()).toBe(true);

        const ownNote = makeNote({
            IsSaved: true,
            User: regularUser,
            FieldState: { UserID: { Dirty: false, OldValue: regularUser.ID } },
        });
        ownNote.UserID = regularUser.ID;
        expect(await ownNote.Save()).toBe(true);
        expect(await ownNote.Delete()).toBe(true);
    });

    it('Astra R5-H1 / Opus R5-M6: governs OriginProposalID as server-only initial link and immutable once set', async () => {
        const propA = '77770000-0000-4000-8000-00000000p001';
        const propB = '77770000-0000-4000-8000-00000000p002';

        // 1. Direct client create with OriginProposalID -> REFUSED
        const clientCreate = makeNote({ IsSaved: false, User: ownerAdmin });
        clientCreate.OriginProposalID = propA;
        expect((await clientCreate.ValidateAsync()).Success).toBe(false);
        expect(await clientCreate.Save({ SkipAsyncValidation: true })).toBe(false);

        // 2. Transaction variable binding on OriginProposalID -> REFUSED
        const tvNote = makeNote({ IsSaved: true, User: ownerAdmin });
        asInternals(tvNote).TransactionGroup = {
            Variables: [{ EntityObject: tvNote, Type: 'Use', FieldName: 'OriginProposalID' }],
        };
        expect((await tvNote.ValidateAsync()).Success).toBe(false);

        // 3. Initial link inside AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION -> ALLOWED
        const serverLink = makeNote({
            IsSaved: true,
            User: ownerAdmin,
            FieldState: { OriginProposalID: { Dirty: true, OldValue: null } },
        });
        serverLink.OriginProposalID = propA;
        // Outside scope -> REFUSED
        expect((await serverLink.ValidateAsync()).Success).toBe(false);
        // Inside record-scoped AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION -> ALLOWED
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Notes'],
                userId: ownerAdmin.ID,
                targetRecordId: serverLink.ID,
            },
            async () => {
                expect((await serverLink.ValidateAsync()).Success).toBe(true);
                expect(await serverLink.Save()).toBe(true);
            },
        );

        // 4. Overwriting or clearing an already-linked OriginProposalID -> REFUSED even inside scope!
        const overwriteNote = makeNote({
            IsSaved: true,
            User: ownerAdmin,
            FieldState: { OriginProposalID: { Dirty: true, OldValue: propA } },
        });
        overwriteNote.OriginProposalID = propB;
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Notes'],
                userId: ownerAdmin.ID,
                targetRecordId: overwriteNote.ID,
            },
            async () => {
                const v = await overwriteNote.ValidateAsync();
                expect(v.Success).toBe(false);
                expect(v.Errors[0].Source).toBe('OriginProposalID');
                expect(await overwriteNote.Save()).toBe(false);
            },
        );
    });

    it('Astra R6-H1 / Opus R6-M5: blocks direct activation or content tampering on proposal-owned Pending drafts outside proposal scope', async () => {
        const propId = '22222222-2222-4222-8222-222222222222';
        const directActivate = makeNote({
            IsSaved: true,
            Status: 'Active',
            IsCanonical: false,
            User: ownerAdmin,
            FieldState: {
                OriginProposalID: { Dirty: false, OldValue: propId },
                Status: { Dirty: true, OldValue: 'Pending' },
                IsCanonical: { Dirty: false, OldValue: false },
            },
        });
        directActivate.OriginProposalID = propId;
        expect((await directActivate.ValidateAsync()).Success).toBe(false);
        expect(await directActivate.Save({ SkipAsyncValidation: true })).toBe(false);
        expect(await directActivate.Save({ ReplayOnly: true })).toBe(false);

        // Editing Note text on a proposal-owned Pending draft directly is also refused.
        const directContentEdit = makeNote({
            IsSaved: true,
            Status: 'Pending',
            IsCanonical: false,
            User: ownerAdmin,
            FieldState: {
                OriginProposalID: { Dirty: false, OldValue: propId },
                Status: { Dirty: false, OldValue: 'Pending' },
                Note: { Dirty: true, OldValue: 'Original draft text' },
            },
        });
        directContentEdit.OriginProposalID = propId;
        directContentEdit.Note = 'Tampered draft text';
        expect((await directContentEdit.ValidateAsync()).Success).toBe(false);

        // Authorized server settlement inside AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION succeeds.
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Notes'],
                userId: ownerAdmin.ID,
                targetRecordId: directActivate.ID,
            },
            async () => {
                expect((await directActivate.ValidateAsync()).Success).toBe(true);
                expect(await directActivate.Save()).toBe(true);
            },
        );
    });

    it('Astra R6-H2: defers vector index mutations via RunAfterCommit inside an open transaction and discards them on rollback', async () => {
        const queued: Array<() => Promise<void> | void> = [];
        const txProvider = {
            TransactionDepth: 1,
            CapturePostCommitToken: () => ({ id: 'tx-1' }),
            RunAfterCommit: (task: () => Promise<void> | void) => {
                queued.push(task);
            },
        };

        const replacement = makeNote({
            IsSaved: false,
            Status: 'Active',
            User: ownerAdmin,
        });
        replacement.ID = 'note-replacement-tx';
        (replacement as unknown as { ProviderToUse: unknown }).ProviderToUse = txProvider;
        expect(await replacement.Save()).toBe(true);

        // Before commit, the singleton vector store MUST NOT have been mutated!
        expect(vectorOps.added).toEqual([]);
        expect(queued).toHaveLength(1);

        // Simulate rollback: queued tasks discarded -> vector store stays completely clean!
        queued.length = 0;
        expect(vectorOps.added).toEqual([]);

        // Now simulate a committed transaction: mutating `replacement.Note` AFTER save but BEFORE commit
        // MUST NOT leak unsaved text into the vector store (Astra R7-M3)!
        vectorOps.addedNotes.length = 0;
        replacement.Note = 'Committed ICF procedure v1';
        expect(await replacement.Save()).toBe(true);
        replacement.Note = 'Unsaved post-save tamper v2';
        expect(vectorOps.added).toEqual([]);
        for (const task of queued.splice(0)) {
            await task();
        }
        expect(vectorOps.added).toEqual(['note-replacement-tx']);
        expect(vectorOps.addedNotes).toEqual(['Committed ICF procedure v1']);

        // Opus R7-L4: Outside a transaction (`Epoch: null`, `TransactionDepth: 0`), vector sync is awaited directly!
        const nonTxProvider = {
            TransactionDepth: 0,
            CapturePostCommitToken: () => ({ Epoch: null, Frames: [] }),
            RunAfterCommit: () => {
                throw new Error('Must NOT defer vector sync when Epoch is null and TransactionDepth is 0');
            },
        };
        const nonTxNote = makeNote({ IsSaved: false, Status: 'Active', User: ownerAdmin });
        nonTxNote.ID = 'note-non-tx-direct';
        (nonTxNote as unknown as { ProviderToUse: unknown }).ProviderToUse = nonTxProvider;
        expect(await nonTxNote.Save()).toBe(true);
        expect(vectorOps.added).toContain('note-non-tx-direct');
    });

    it('Astra R7-M2: blocks partial-load bypasses when OriginProposalID or prior Status is omitted', async () => {
        const propId = '22222222-2222-4222-8222-222222222222';
        // 1. Saved Pending note loaded WITHOUT OriginProposalID -> material Note edit refused fail-closed!
        const unloadedOriginEdit = makeNote({
            IsSaved: true,
            Status: 'Pending',
            IsCanonical: false,
            User: ownerAdmin,
            FieldState: {
                OriginProposalID: { Dirty: false, NotLoaded: true, OldValue: undefined },
                Status: { Dirty: false, OldValue: 'Pending' },
                Note: { Dirty: true, OldValue: 'Original' },
            },
        });
        unloadedOriginEdit.Note = 'Tampered without loading OriginProposalID';
        expect((await unloadedOriginEdit.ValidateAsync()).Success).toBe(false);

        // 2. Saved note with OriginProposalID where Status was omitted on load and then assigned directly
        //    (clearing NotLoaded while leaving OldValue undefined) -> refused fail-closed!
        const omittedStatusActivate = makeNote({
            IsSaved: true,
            Status: 'Active',
            IsCanonical: false,
            User: ownerAdmin,
            FieldState: {
                OriginProposalID: { Dirty: false, OldValue: propId },
                Status: { Dirty: true, NotLoaded: false, OldValue: undefined },
            },
        });
        omittedStatusActivate.OriginProposalID = propId;
        expect((await omittedStatusActivate.ValidateAsync()).Success).toBe(false);
    });

    it('Astra R9-H5 & H6 / Opus R8-M5: provider-mismatch skips global AIEngine vector sync, same-provider reload failure evicts instead of indexing stripped fallback, and minimal stub preserves EntityInfo + scope fields', async () => {
        // 1. Astra R9-H5: Secondary provider Save & Delete MUST NOT touch Primary AIEngine.Instance vector store!
        const origLoaded = (AIEngine.Instance as unknown as Record<string, unknown>).Loaded;
        const origBase = (AIEngine.Instance as unknown as Record<string, unknown>).Base;
        Object.assign(AIEngine.Instance, {
            Loaded: true,
            Base: { ProviderToUse: { InstanceConnectionString: 'primary-A' } },
        });
        try {
            const queuedMismatch: Array<() => Promise<void>> = [];
            const mismatchProvider = {
                Entities: [],
                InstanceConnectionString: 'secondary-B',
                TransactionDepth: 1,
                CapturePostCommitToken: () => ({ Epoch: 2, Frames: [] }),
                RunAfterCommit: (fn: () => Promise<void>) => { queuedMismatch.push(fn); },
                GetEntityObject: vi.fn(async () => { throw new Error('should not even reload on mismatch'); }),
            };
            vectorOps.addedRecords.length = 0;
            vectorOps.removed.length = 0;
            const noteB = makeNote({ IsSaved: false, Status: 'Active', User: ownerAdmin });
            noteB.ID = 'note-provider-b-isolated';
            (noteB as unknown as { ProviderToUse: unknown }).ProviderToUse = mismatchProvider;
            expect(await noteB.Save()).toBe(true);
            for (const task of queuedMismatch.splice(0)) await task();
            expect(vectorOps.addedRecords).toHaveLength(0);
            expect(vectorOps.removed).toHaveLength(0);

            expect(await noteB.Delete()).toBe(true);
            for (const task of queuedMismatch.splice(0)) await task();
            expect(vectorOps.removed).toHaveLength(0);
        } finally {
            (AIEngine.Instance as unknown as Record<string, unknown>).Loaded = origLoaded;
            (AIEngine.Instance as unknown as Record<string, unknown>).Base = origBase;
        }

        // 2. Astra R9-H6: Same-provider deferred reload failure evicts stale vector entry instead of indexing a stripped snapshot!
        const queuedReloadFail: Array<() => Promise<void>> = [];
        const reloadFailProvider = {
            Entities: [],
            TransactionDepth: 1,
            CapturePostCommitToken: () => ({ Epoch: 3, Frames: [] }),
            RunAfterCommit: (fn: () => Promise<void>) => { queuedReloadFail.push(fn); },
            GetEntityObject: vi.fn(async () => {
                throw new Error('Simulated transient post-commit reload failure');
            }),
        };
        vectorOps.addedRecords.length = 0;
        vectorOps.removed.length = 0;
        const reloadFailNote = makeNote({ IsSaved: false, Status: 'Active', User: ownerAdmin });
        reloadFailNote.ID = 'note-reload-fail-evicted';
        (reloadFailNote as unknown as { ProviderToUse: unknown }).ProviderToUse = reloadFailProvider;
        expect(await reloadFailNote.Save()).toBe(true);
        for (const task of queuedReloadFail.splice(0)) await task();
        expect(reloadFailProvider.GetEntityObject).toHaveBeenCalled();
        expect(vectorOps.addedRecords).toHaveLength(0);
        expect(vectorOps.removed).toContain('note-reload-fail-evicted');

        // 3. Opus R8-M5 + H6: Minimal non-reloading test stub preserves full EntityInfo, canonical & scope fields.
        const queuedStub: Array<() => Promise<void>> = [];
        const nonReloadingStub = {
            TransactionDepth: 1,
            CapturePostCommitToken: () => ({ Epoch: 4, Frames: [] }),
            RunAfterCommit: (fn: () => Promise<void>) => { queuedStub.push(fn); },
        };
        vectorOps.addedRecords.length = 0;
        const scopedNote = makeNote({ IsSaved: false, Status: 'Active', User: ownerAdmin });
        scopedNote.ID = 'note-tenant-a-scoped';
        (scopedNote as unknown as Record<string, unknown>).EntityInfo = { Name: 'MJ: AI Agent Notes' };
        (scopedNote as unknown as Record<string, unknown>).PrimaryScopeEntityID = 'ent-tenant-1';
        (scopedNote as unknown as Record<string, unknown>).PrimaryScopeRecordID = 'tenant-alpha-id';
        (scopedNote as unknown as Record<string, unknown>).SecondaryScopes = '{"region":"eu"}';
        (scopedNote as unknown as { ProviderToUse: unknown }).ProviderToUse = nonReloadingStub;
        expect(await scopedNote.Save()).toBe(true);
        for (const task of queuedStub.splice(0)) await task();
        expect(vectorOps.addedRecords).toHaveLength(1);
        expect(vectorOps.addedRecords[0]).toMatchObject({
            ID: 'note-tenant-a-scoped',
            EntityInfo: { Name: 'MJ: AI Agent Notes' },
            PrimaryScopeEntityID: 'ent-tenant-1',
            PrimaryScopeRecordID: 'tenant-alpha-id',
            SecondaryScopes: '{"region":"eu"}',
        });
    });

    it('Astra R14-H7: blocks direct Provisional -> Active activation, material edit, and deletion of proposal-owned Provisional notes outside settlement scope', async () => {
        const proposalId = 'c1400000-0000-4000-8000-000000008801';

        // 1. Direct Provisional -> Active transition by otherwise authorized owner MUST fail!
        const activateNote = makeNote({
            IsSaved: true,
            Status: 'Active',
            User: ownerAdmin,
            FieldState: {
                Status: { Dirty: true, OldValue: 'Provisional' },
                OriginProposalID: { Dirty: false, OldValue: proposalId },
                UserID: { Dirty: false, OldValue: ownerAdmin.ID },
            },
        });
        activateNote.OriginProposalID = proposalId;
        activateNote.UserID = ownerAdmin.ID;
        const activateVal = await activateNote.ValidateAsync();
        expect(activateVal.Success).toBe(false);
        expect(activateVal.Errors.map((e) => e.Message).join(' ')).toMatch(/proposal-owned|Provisional|settlement/i);
        expect(await activateNote.Save()).toBe(false);
        expect(asInternals(activateNote).SaveCalls).toBe(0);

        // 2. Direct material content edit on proposal-owned Provisional note MUST fail!
        const editNote = makeNote({
            IsSaved: true,
            Status: 'Provisional',
            User: ownerAdmin,
            FieldState: {
                Status: { Dirty: false, OldValue: 'Provisional' },
                OriginProposalID: { Dirty: false, OldValue: proposalId },
                Note: { Dirty: true, OldValue: 'Original provisional cheese aging rule' },
                UserID: { Dirty: false, OldValue: ownerAdmin.ID },
            },
        });
        editNote.OriginProposalID = proposalId;
        editNote.UserID = ownerAdmin.ID;
        editNote.Note = 'Tampered provisional content';
        const editVal = await editNote.ValidateAsync();
        expect(editVal.Success).toBe(false);
        expect(await editNote.Save()).toBe(false);
        expect(asInternals(editNote).SaveCalls).toBe(0);

        // 3. Direct Delete() on proposal-owned Provisional note outside settlement scope MUST fail!
        const delNote = makeNote({
            IsSaved: true,
            Status: 'Provisional',
            User: ownerAdmin,
            FieldState: {
                Status: { Dirty: false, OldValue: 'Provisional' },
                OriginProposalID: { Dirty: false, OldValue: proposalId },
                UserID: { Dirty: false, OldValue: ownerAdmin.ID },
            },
        });
        delNote.OriginProposalID = proposalId;
        delNote.UserID = ownerAdmin.ID;
        expect(await delNote.Delete()).toBe(false);
    });

    it('Opus R15-M11: blocks direct client reactivation of Archived or Revoked proposal-owned notes back to Active or Provisional outside settlement scope', async () => {
        const proposalId = 'c1500000-0000-4000-8000-000000008802';
        for (const fromStatus of ['Archived', 'Revoked'] as const) {
            for (const toStatus of ['Active', 'Provisional'] as const) {
                const resurrectNote = makeNote({
                    IsSaved: true,
                    Status: toStatus,
                    User: ownerAdmin,
                    FieldState: {
                        Status: { Dirty: true, OldValue: fromStatus },
                        OriginProposalID: { Dirty: false, OldValue: proposalId },
                        UserID: { Dirty: false, OldValue: ownerAdmin.ID },
                    },
                });
                resurrectNote.OriginProposalID = proposalId;
                resurrectNote.UserID = ownerAdmin.ID;
                const val = await resurrectNote.ValidateAsync();
                expect(val.Success).toBe(false);
                expect(val.Errors.map((e) => e.Message).join(' ')).toMatch(/proposal-owned|Archived|Revoked|reactivat|settlement/i);
                expect(await resurrectNote.Save()).toBe(false);
                expect(asInternals(resurrectNote).SaveCalls).toBe(0);
            }
        }
    });

    it('D54 / W5P2: stamps CanonApprovedByUserID from scope frame onBehalfOfUserId when System persists promotion for an approving human steward', async () => {
        const systemUser = {
            ID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e',
            Name: 'System',
            Email: 'system@example.com',
            Type: 'Owner',
            UserRoles: [{ Role: 'System' }],
        } as unknown as UserInfo;
        const note = makeNote({
            IsSaved: true,
            IsCanonical: true,
            Status: 'Active',
            User: systemUser,
            FieldState: {
                IsCanonical: { Dirty: true, OldValue: false },
                Status: { Dirty: true, OldValue: 'Pending' },
            },
        });
        note.ID = '11111111-1111-4111-8111-111111111111';

        const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
                source: 'ServerEngine',
                allowedEntities: ['MJ: AI Agent Notes'],
                userId: systemUser.ID,
                onBehalfOfUserId: steward.ID,
                targetRecordId: note.ID,
            },
            () => note.Save(),
        );
        expect(saved).toBe(true);
        expect(note.CanonApprovedByUserID).toBe(steward.ID);
        expect(note.CanonApprovedAt).toBeInstanceOf(Date);
    });
});
