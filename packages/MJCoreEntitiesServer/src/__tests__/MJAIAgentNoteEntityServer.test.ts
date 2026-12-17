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
    AIAgentNoteCanonMemberAdapter,
    type MJAIAgentNoteEntity,
} from '@memberjunction/core-entities';

const { vectorOps } = vi.hoisted(() => ({
    vectorOps: {
        added: [] as string[],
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
            AddOrUpdateSingleNoteEmbedding: vi.fn((note: { ID: string }) => {
                vectorOps.added.push(note.ID);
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
});
