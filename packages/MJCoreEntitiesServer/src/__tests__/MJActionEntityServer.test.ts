import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ServerOperationScopeManager, UserInfo } from '@memberjunction/core';
import type { MJActionEntity } from '@memberjunction/core-entities';
import { RunAsMetadataPush } from '../custom/seededMetadataPush';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => <T>(target: T) => target,
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockMetadata {
        public get ProviderType() {
            return 'Database';
        }
    }
    return {
        ...actual,
        Metadata: MockMetadata,
    };
});

type MockFieldValue = string | Date | boolean | null | undefined;

interface MockFieldState {
    Name: string;
    Dirty: boolean;
    OldValue?: MockFieldValue;
}

const storedStateRef: {
    current: {
        CodeApprovalStatus: MJActionEntity['CodeApprovalStatus'] | null;
        CodeApprovedByUserID: string | null;
        CodeApprovedAt: Date | null;
    } | null;
} = { current: null };

interface MockRecordChangeRow {
    UserID: string | null;
    Type?: string | null;
    ChangesJSON?: string | null;
}

const lastAuthorRef: { current: string | null } = { current: null };
const recordChangesOverrideRef: {
    current:
        | { Success: boolean; ErrorMessage?: string; Results: MockRecordChangeRow[] }
        | ((params: { StartRow?: number; MaxRows?: number }) => { Success: boolean; ErrorMessage?: string; Results: MockRecordChangeRow[] })
        | null;
} = { current: null };

vi.mock('@memberjunction/actions-base', () => {
    class MockActionEntityExtended {
        public ID = 'act-1';
        public Name = 'Test Action';
        public Type: MJActionEntity['Type'] = 'Generated';
        public CodeLocked = false;
        public ForceCodeGeneration = false;
        public IsSaved = false;
        public Code: string | null = 'return { Success: true };';
        public UserPrompt: string | null = 'Do thing';
        public CodeComments: string | null = null;
        public CodeApprovalStatus: MJActionEntity['CodeApprovalStatus'] = 'Pending';
        public CodeApprovedAt: Date | null = null;
        public CodeApprovedByUserID: string | null = null;
        public ContextCurrentUser: UserInfo | null = null;
        public EntityInfo = { ID: 'ent-actions', Name: 'MJ: Actions' };
        public PrimaryKey = { ToWhereClause: () => `ID='act-1'` };
        public ProviderToUse = {
            BeginTransaction: vi.fn().mockResolvedValue(true),
            CommitTransaction: vi.fn().mockResolvedValue(true),
            RollbackTransaction: vi.fn().mockResolvedValue(true),
        };
        public RunViewProviderToUse = {
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string; StartRow?: number; MaxRows?: number }) => {
                if (params.EntityName === 'MJ: Record Changes') {
                    if (recordChangesOverrideRef.current) {
                        return typeof recordChangesOverrideRef.current === 'function'
                            ? recordChangesOverrideRef.current(params)
                            : recordChangesOverrideRef.current;
                    }
                    return {
                        Success: true,
                        Results: lastAuthorRef.current ? [{ UserID: lastAuthorRef.current, Type: 'Create', ChangesJSON: null }] : [],
                    };
                }
                return {
                    Success: true,
                    Results: storedStateRef.current ? [storedStateRef.current] : [],
                };
            }),
        };

        protected fields = new Map<string, MockFieldState>([
            ['Code', { Name: 'Code', Dirty: false }],
            ['UserPrompt', { Name: 'UserPrompt', Dirty: false }],
            ['RuntimeActionConfiguration', { Name: 'RuntimeActionConfiguration', Dirty: false }],
            ['CodeApprovalStatus', { Name: 'CodeApprovalStatus', Dirty: false, OldValue: 'Pending' }],
        ]);

        public GetFieldByName(name: string): MockFieldState | undefined {
            return this.fields.get(name);
        }

        public SetFieldState(name: string, dirty: boolean, oldValue?: MockFieldValue): void {
            this.fields.set(name, { Name: name, Dirty: dirty, OldValue: oldValue });
        }

        public async Save(): Promise<boolean> {
            return true;
        }
    }

    return {
        MJActionEntityExtended: MockActionEntityExtended,
        ActionEngineBase: {
            Instance: {
                Config: vi.fn().mockResolvedValue(true),
            },
        },
    };
});

vi.mock('@memberjunction/doc-utils', () => ({
    DocumentationEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(true),
        },
    },
}));

import { MJActionEntityServer } from '../custom/MJActionEntityServer.server';

function makeUser(id: string): UserInfo {
    return new UserInfo(null, { ID: id, Name: 'Approver', Email: 'approver@example.com', Type: 'Owner' });
}

interface ActionTestHarness extends MJActionEntityServer {
    SetFieldState(name: string, dirty: boolean, oldValue?: MockFieldValue): void;
}

describe('MJActionEntityServer Code Approval Lifecycle (Generated & Runtime)', () => {
    let action: ActionTestHarness;

    beforeEach(() => {
        storedStateRef.current = null;
        lastAuthorRef.current = null;
        recordChangesOverrideRef.current = null;
        action = new MJActionEntityServer({} as never, null) as ActionTestHarness;
        action.Type = 'Generated';
        action.CodeLocked = true;
        action.IsSaved = true;
        action.ContextCurrentUser = makeUser('approver-user-1');
    });

    it('stamps CodeApprovedByUserID and CodeApprovedAt server-side on transition to Approved (ignoring client-spoofed values)', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Pending',
            CodeApprovedByUserID: null,
            CodeApprovedAt: null,
        };
        lastAuthorRef.current = 'original-author-user';
        action.CodeApprovalStatus = 'Approved';
        action.CodeApprovedByUserID = 'spoofed-attacker-id';
        action.CodeApprovedAt = new Date('2020-01-01T00:00:00Z');

        const saved = await action.Save();
        expect(saved).toBe(true);
        expect(action.CodeApprovedByUserID).toBe('approver-user-1');
        expect(action.CodeApprovedAt).toBeInstanceOf(Date);
        expect(action.CodeApprovedAt!.getFullYear()).toBeGreaterThanOrEqual(2026);
    });

    it('rejects transition to Approved without ContextCurrentUser', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Pending',
            CodeApprovedByUserID: null,
            CodeApprovedAt: null,
        };
        action.Type = 'Runtime';
        action.ContextCurrentUser = null;
        action.CodeApprovalStatus = 'Approved';

        await expect(action.Save()).rejects.toThrow(/ContextCurrentUser/);
    });

    it('resets CodeApprovalStatus to Pending and clears approval metadata when Code changes on Generated action', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Approved',
            CodeApprovedByUserID: 'approver-user-1',
            CodeApprovedAt: new Date('2026-01-01T00:00:00Z'),
        };
        action.Type = 'Generated';
        action.CodeApprovalStatus = 'Approved';
        action.SetFieldState('Code', true);

        const saved = await action.Save();
        expect(saved).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Pending');
        expect(action.CodeApprovedByUserID).toBeNull();
        expect(action.CodeApprovedAt).toBeNull();
    });

    it('resets CodeApprovalStatus to Pending and clears approval metadata when Code or UserPrompt changes on Runtime action — even if Approved is also sent', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Approved',
            CodeApprovedByUserID: 'approver-user-1',
            CodeApprovedAt: new Date('2026-01-01T00:00:00Z'),
        };
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Approved'; // self-approval attempt in same Save()
        action.SetFieldState('Code', true);

        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Pending');
        expect(action.CodeApprovedByUserID).toBeNull();
        expect(action.CodeApprovedAt).toBeNull();

        // Also when UserPrompt changes on Runtime action
        storedStateRef.current = {
            CodeApprovalStatus: 'Approved',
            CodeApprovedByUserID: 'approver-user-1',
            CodeApprovedAt: new Date('2026-01-01T00:00:00Z'),
        };
        action.CodeApprovalStatus = 'Approved';
        action.SetFieldState('Code', false);
        action.SetFieldState('UserPrompt', true);

        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Pending');
        expect(action.CodeApprovedByUserID).toBeNull();
        expect(action.CodeApprovedAt).toBeNull();
    });

    it('preserves stored approver when saving already-Approved Runtime action without Code/UserPrompt changes', async () => {
        const originalDate = new Date('2026-05-01T12:00:00Z');
        storedStateRef.current = {
            CodeApprovalStatus: 'Approved',
            CodeApprovedByUserID: 'original-approver',
            CodeApprovedAt: originalDate,
        };
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Approved';
        action.CodeApprovedByUserID = 'tampered-user';

        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Approved');
        expect(action.CodeApprovedByUserID).toBe('original-approver');
        expect(action.CodeApprovedAt?.toISOString()).toBe(originalDate.toISOString());
    });

    it('forces CodeApprovalStatus=Pending on brand-new Generated action with CodeLocked=true even if Approved is requested in creation Save()', async () => {
        action.IsSaved = false;
        action.Type = 'Generated';
        action.CodeLocked = true;
        action.Code = 'return { Success: true };';
        action.UserPrompt = 'Pre-written locked code';
        action.CodeApprovalStatus = 'Approved';
        action.CodeApprovedByUserID = 'creator-user';
        action.CodeApprovedAt = new Date('2026-01-01T00:00:00Z');

        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Pending');
        expect(action.CodeApprovedByUserID).toBeNull();
        expect(action.CodeApprovedAt).toBeNull();
    });

    it('forces CodeApprovalStatus=Pending on brand-new Runtime action created with Code and CodeApprovalStatus=Approved in the same Save()', async () => {
        action.IsSaved = false;
        action.Type = 'Runtime';
        action.Code = 'return { ok: true };';
        action.CodeApprovalStatus = 'Approved';
        action.CodeApprovedByUserID = 'creator-user';
        action.CodeApprovedAt = new Date('2026-01-01T00:00:00Z');

        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Pending');
        expect(action.CodeApprovedByUserID).toBeNull();
        expect(action.CodeApprovedAt).toBeNull();
    });

    it('forces CodeApprovalStatus=Pending on brand-new Generated action (CodeLocked=false) with pre-populated Code when Approved is requested in creation Save()', async () => {
        action.IsSaved = false;
        action.Type = 'Generated';
        action.CodeLocked = false;
        action.Code = 'return { cloned: true };';
        action.CodeApprovalStatus = 'Approved';

        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Pending');
        expect(action.CodeApprovedByUserID).toBeNull();
        expect(action.CodeApprovedAt).toBeNull();
    });

    it('clears CodeApprovedByUserID and CodeApprovedAt when an Approved action is transitioned to Rejected', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Approved',
            CodeApprovedByUserID: 'approver-user-1',
            CodeApprovedAt: new Date('2026-01-01T00:00:00Z'),
        };
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Rejected';

        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Rejected');
        expect(action.CodeApprovedByUserID).toBeNull();
        expect(action.CodeApprovedAt).toBeNull();
    });

    it('resets CodeApprovalStatus to Pending when a saved Custom action transitions Type to Runtime with Approved status', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Approved',
            CodeApprovedByUserID: 'approver-user-1',
            CodeApprovedAt: new Date('2026-01-01T00:00:00Z'),
        };
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Approved';
        action.SetFieldState('Type', true, 'Custom');

        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Pending');
        expect(action.CodeApprovedByUserID).toBeNull();
        expect(action.CodeApprovedAt).toBeNull();
    });

    it('resets CodeApprovalStatus to Pending when RuntimeActionConfiguration changes on an Approved Runtime action', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Approved',
            CodeApprovedByUserID: 'approver-user-1',
            CodeApprovedAt: new Date('2026-01-01T00:00:00Z'),
        };
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Approved';
        action.SetFieldState('RuntimeActionConfiguration', true);

        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Pending');
        expect(action.CodeApprovedByUserID).toBeNull();
        expect(action.CodeApprovedAt).toBeNull();
    });

    it('refuses self-approval when ContextCurrentUser matches the user who last modified the action', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Pending',
            CodeApprovedByUserID: null,
            CodeApprovedAt: null,
        };
        lastAuthorRef.current = 'approver-user-1';
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Approved';

        await expect(action.Save()).rejects.toThrow(/Self-approval is not permitted/);

        // A different reviewer can approve cleanly
        action.ContextCurrentUser = makeUser('reviewer-user-2');
        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Approved');
        expect(action.CodeApprovedByUserID).toBe('reviewer-user-2');
    });

    it('fails closed and refuses approval when MJ: Record Changes history query fails', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Pending',
            CodeApprovedByUserID: null,
            CodeApprovedAt: null,
        };
        recordChangesOverrideRef.current = {
            Success: false,
            ErrorMessage: 'Record Changes table unavailable',
            Results: [],
        };
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Approved';

        await expect(action.Save()).rejects.toThrow(/Cannot verify code authorship history.*refusing approval/);
    });

    it('ignores trivial non-code edits by another user so the last Code/UserPrompt/Type/RuntimeActionConfiguration author still cannot self-approve', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Pending',
            CodeApprovedByUserID: null,
            CodeApprovedAt: null,
        };
        recordChangesOverrideRef.current = {
            Success: true,
            Results: [
                // Most recent edit is a trivial Description update by reviewer-user-2
                {
                    UserID: 'reviewer-user-2',
                    Type: 'Update',
                    ChangesJSON: JSON.stringify({
                        Description: { field: 'Description', oldValue: 'old', newValue: 'new' },
                    }),
                },
                // Preceding edit actually modified RuntimeActionConfiguration by approver-user-1
                {
                    UserID: 'approver-user-1',
                    Type: 'Update',
                    ChangesJSON: JSON.stringify({
                        RuntimeActionConfiguration: { field: 'RuntimeActionConfiguration', oldValue: '{}', newValue: '{"limits":{"networkAccess":true}}' },
                    }),
                },
            ],
        };
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Approved';
        action.ContextCurrentUser = makeUser('approver-user-1');

        await expect(action.Save()).rejects.toThrow(/Self-approval is not permitted/);

        // Once reviewer-user-2 modifies Code itself, approver-user-1 may approve reviewer-user-2's change
        recordChangesOverrideRef.current = {
            Success: true,
            Results: [
                {
                    UserID: 'reviewer-user-2',
                    Type: 'Update',
                    ChangesJSON: JSON.stringify({
                        Code: { field: 'Code', oldValue: 'return 1;', newValue: 'return 2;' },
                    }),
                },
                {
                    UserID: 'approver-user-1',
                    Type: 'Create',
                    ChangesJSON: null,
                },
            ],
        };
        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Approved');
        expect(action.CodeApprovedByUserID).toBe('approver-user-1');
    });

    it('fails closed and refuses approval when MJ: Record Changes returns zero rows (e.g., change tracking disabled) (#33)', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Pending',
            CodeApprovedByUserID: null,
            CodeApprovedAt: null,
        };
        recordChangesOverrideRef.current = { Success: true, Results: [] };
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Approved';
        action.ContextCurrentUser = makeUser('reviewer-user-2');

        await expect(action.Save()).rejects.toThrow(/no MJ: Record Changes rows found.*refusing approval/);
    });

    it('fails closed and refuses approval when the code-bearing Record Change row has a null UserID (#33)', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Pending',
            CodeApprovedByUserID: null,
            CodeApprovedAt: null,
        };
        recordChangesOverrideRef.current = {
            Success: true,
            Results: [
                {
                    UserID: null,
                    Type: 'Update',
                    ChangesJSON: JSON.stringify({
                        Code: { field: 'Code', oldValue: 'a', newValue: 'b' },
                    }),
                },
            ],
        };
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Approved';
        action.ContextCurrentUser = makeUser('reviewer-user-2');

        await expect(action.Save()).rejects.toThrow(/has no UserID.*refusing approval/);
    });

    it('paginates past >50 trivial edits to find the code author on page 2 and refuses self-approval (#33)', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Pending',
            CodeApprovedByUserID: null,
            CodeApprovedAt: null,
        };
        const trivialEdits: MockRecordChangeRow[] = Array.from({ length: 65 }, (_, i) => ({
            UserID: 'reviewer-user-2',
            Type: 'Update',
            ChangesJSON: JSON.stringify({
                Description: { field: 'Description', oldValue: `d${i}`, newValue: `d${i + 1}` },
            }),
        }));
        const allRows: MockRecordChangeRow[] = [
            ...trivialEdits,
            {
                UserID: 'approver-user-1',
                Type: 'Update',
                ChangesJSON: JSON.stringify({
                    Code: { field: 'Code', oldValue: 'return 1;', newValue: 'return 2;' },
                }),
            },
        ];
        recordChangesOverrideRef.current = ({ StartRow = 0, MaxRows = 50 }) => ({
            Success: true,
            Results: allRows.slice(StartRow, StartRow + MaxRows),
        });
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Approved';
        action.ContextCurrentUser = makeUser('approver-user-1');

        await expect(action.Save()).rejects.toThrow(/Self-approval is not permitted/);

        // A distinct reviewer is still permitted once authorship is verified on page 2
        action.ContextCurrentUser = makeUser('reviewer-user-2');
        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovedByUserID).toBe('reviewer-user-2');
    });

    it('fails closed and refuses approval when the bounded history window (500 rows) is exhausted without a code-bearing change (#33)', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Pending',
            CodeApprovedByUserID: null,
            CodeApprovedAt: null,
        };
        recordChangesOverrideRef.current = ({ MaxRows = 50 }) => ({
            Success: true,
            Results: Array.from({ length: MaxRows }, () => ({
                UserID: 'reviewer-user-2',
                Type: 'Update',
                ChangesJSON: JSON.stringify({
                    Description: { field: 'Description', oldValue: 'x', newValue: 'y' },
                }),
            })),
        });
        action.Type = 'Runtime';
        action.CodeApprovalStatus = 'Approved';
        action.ContextCurrentUser = makeUser('approver-user-1');

        await expect(action.Save()).rejects.toThrow(/no code-bearing change found across 500.*refusing approval/);
    });

    it('Finding 51 (D53): flipping an approved Generated action to Custom while editing its Code resets approval to Pending and clears the stamps', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Approved',
            CodeApprovedByUserID: 'approver-user-1',
            CodeApprovedAt: new Date('2026-01-01T00:00:00Z'),
        };
        action.Type = 'Custom';
        action.Code = 'return { Success: true, Edited: true };';
        action.CodeApprovalStatus = 'Approved';
        action.SetFieldState('Type', true, 'Generated');
        action.SetFieldState('Code', true, 'return { Success: true };');

        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Pending');
        expect(action.CodeApprovedByUserID).toBeNull();
        expect(action.CodeApprovedAt).toBeNull();
    });

    it('Finding 51 (D53): flipping an approved Generated action to Custom without touching Code still resets approval (a Type change never keeps approval)', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Approved',
            CodeApprovedByUserID: 'approver-user-1',
            CodeApprovedAt: new Date('2026-01-01T00:00:00Z'),
        };
        action.Type = 'Custom';
        action.CodeApprovalStatus = 'Approved';
        action.SetFieldState('Type', true, 'Generated');

        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Pending');
        expect(action.CodeApprovedByUserID).toBeNull();
    });

    it('Finding 51 (D53): a Custom action carrying code goes through the self-approval check and server stamping when approved', async () => {
        storedStateRef.current = {
            CodeApprovalStatus: 'Pending',
            CodeApprovedByUserID: null,
            CodeApprovedAt: null,
        };
        action.Type = 'Custom';
        action.Code = 'return { Success: true };';
        action.CodeApprovalStatus = 'Approved';
        lastAuthorRef.current = 'approver-user-1';
        await expect(action.Save()).rejects.toThrow(/Self-approval is not permitted/);

        lastAuthorRef.current = 'original-author-user';
        action.CodeApprovedByUserID = 'spoofed-attacker-id';
        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovedByUserID).toBe('approver-user-1');
        expect(action.CodeApprovedAt).toBeInstanceOf(Date);
    });

    it('D55/1.1: a hand-written Custom action with no code and no runtime configuration clears client-sent approval stamps', async () => {
        action.Type = 'Custom';
        action.Code = null;
        action.RuntimeActionConfiguration = null;
        action.CodeApprovalStatus = 'Approved';
        action.CodeApprovedByUserID = 'someone';
        action.CodeApprovedAt = new Date('2030-01-01T00:00:00Z');
        expect(await action.Save()).toBe(true);
        expect(action.CodeApprovalStatus).toBe('Approved');
        expect(action.CodeApprovedByUserID).toBeNull();
        expect(action.CodeApprovedAt).toBeNull();
    });

    describe('MetadataSync push (RunAsMetadataPush)', () => {
        it('keeps CodeApprovalStatus=Approved and clears stale human approval stamps when updating Code or RuntimeActionConfiguration during metadata push', async () => {
            const originalDate = new Date('2026-05-01T12:00:00Z');
            storedStateRef.current = {
                CodeApprovalStatus: 'Approved',
                CodeApprovedByUserID: 'original-approver',
                CodeApprovedAt: originalDate,
            };
            action.Type = 'Runtime';
            action.CodeApprovalStatus = 'Approved';
            action.CodeApprovedByUserID = 'tampered-user';
            action.SetFieldState('Code', true);

            const savedCode = await RunAsMetadataPush(() => action.Save());
            expect(savedCode).toBe(true);
            expect(action.CodeApprovalStatus).toBe('Approved');
            expect(action.CodeApprovedByUserID).toBeNull();
            expect(action.CodeApprovedAt).toBeNull();

            // Also when RuntimeActionConfiguration changes (e.g. UUID casing normalization on PostgreSQL)
            storedStateRef.current = {
                CodeApprovalStatus: 'Approved',
                CodeApprovedByUserID: 'original-approver',
                CodeApprovedAt: originalDate,
            };
            action.CodeApprovalStatus = 'Approved';
            action.CodeApprovedByUserID = 'tampered-user';
            action.CodeApprovedAt = originalDate;
            action.SetFieldState('Code', false);
            action.SetFieldState('RuntimeActionConfiguration', true);

            const savedConfig = await RunAsMetadataPush(() => action.Save());
            expect(savedConfig).toBe(true);
            expect(action.CodeApprovalStatus).toBe('Approved');
            expect(action.CodeApprovedByUserID).toBeNull();
            expect(action.CodeApprovedAt).toBeNull();
        });

        it('preserves stored approval stamps when a metadata push updates non-code fields on an Approved Runtime action', async () => {
            const originalDate = new Date('2026-05-01T12:00:00Z');
            storedStateRef.current = {
                CodeApprovalStatus: 'Approved',
                CodeApprovedByUserID: 'original-approver',
                CodeApprovedAt: originalDate,
            };
            action.Type = 'Runtime';
            action.CodeApprovalStatus = 'Approved';
            action.CodeApprovedByUserID = 'tampered-user';

            const saved = await RunAsMetadataPush(() => action.Save());
            expect(saved).toBe(true);
            expect(action.CodeApprovalStatus).toBe('Approved');
            expect(action.CodeApprovedByUserID).toBe('original-approver');
            expect(action.CodeApprovedAt?.toISOString()).toBe(originalDate.toISOString());
        });

        it('keeps CodeApprovalStatus=Approved when creating a brand-new seeded Runtime action during metadata push', async () => {
            action.IsSaved = false;
            action.Type = 'Runtime';
            action.Code = 'return { ok: true };';
            action.CodeApprovalStatus = 'Approved';
            action.CodeApprovedByUserID = 'spoofed-user';
            action.CodeApprovedAt = new Date('2020-01-01T00:00:00Z');

            const saved = await RunAsMetadataPush(() => action.Save());
            expect(saved).toBe(true);
            expect(action.CodeApprovalStatus).toBe('Approved');
            expect(action.CodeApprovedByUserID).toBeNull();
            expect(action.CodeApprovedAt).toBeNull();
        });

        it('allows metadata push to restore Pending -> Approved on a seeded Runtime action even when the push user last modified it', async () => {
            storedStateRef.current = {
                CodeApprovalStatus: 'Pending',
                CodeApprovedByUserID: null,
                CodeApprovedAt: null,
            };
            lastAuthorRef.current = 'approver-user-1';
            action.Type = 'Runtime';
            action.CodeApprovalStatus = 'Approved';

            const saved = await RunAsMetadataPush(() => action.Save());
            expect(saved).toBe(true);
            expect(action.CodeApprovalStatus).toBe('Approved');
            expect(action.CodeApprovedByUserID).toBeNull();
            expect(action.CodeApprovedAt).toBeNull();
        });

        it('clears approval stamps when a metadata push sets a Runtime action to Pending or Rejected', async () => {
            storedStateRef.current = {
                CodeApprovalStatus: 'Approved',
                CodeApprovedByUserID: 'original-approver',
                CodeApprovedAt: new Date('2026-05-01T12:00:00Z'),
            };
            action.Type = 'Runtime';
            action.CodeApprovalStatus = 'Pending';

            const saved = await RunAsMetadataPush(() => action.Save());
            expect(saved).toBe(true);
            expect(action.CodeApprovalStatus).toBe('Pending');
            expect(action.CodeApprovedByUserID).toBeNull();
            expect(action.CodeApprovedAt).toBeNull();
        });

        it('still enforces Pending reset and self-approval refusal inside RunInClientCrudBoundary even when nested in RunAsMetadataPush', async () => {
            storedStateRef.current = {
                CodeApprovalStatus: 'Approved',
                CodeApprovedByUserID: 'original-approver',
                CodeApprovedAt: new Date('2026-05-01T12:00:00Z'),
            };
            action.Type = 'Runtime';
            action.CodeApprovalStatus = 'Approved';
            action.SetFieldState('Code', true);

            const savedEdit = await RunAsMetadataPush(() =>
                ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => action.Save())
            );
            expect(savedEdit).toBe(true);
            expect(action.CodeApprovalStatus).toBe('Pending');
            expect(action.CodeApprovedByUserID).toBeNull();
            expect(action.CodeApprovedAt).toBeNull();

            storedStateRef.current = {
                CodeApprovalStatus: 'Pending',
                CodeApprovedByUserID: null,
                CodeApprovedAt: null,
            };
            lastAuthorRef.current = 'approver-user-1';
            action.CodeApprovalStatus = 'Approved';
            action.SetFieldState('Code', false);

            await expect(
                RunAsMetadataPush(() =>
                    ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => action.Save())
                )
            ).rejects.toThrow(/Self-approval is not permitted/);
        });

        it('still forces Pending when new code is AI-generated during Save even inside RunAsMetadataPush', async () => {
            action.IsSaved = true;
            action.Type = 'Generated';
            action.CodeLocked = false;
            action.ForceCodeGeneration = true;
            action.CodeApprovalStatus = 'Approved';
            vi.spyOn(action, 'GenerateCode').mockResolvedValue({
                Success: true,
                Code: 'return { generated: true };',
                Comments: 'generated',
                LibrariesUsed: [],
            });
            vi.spyOn(action as unknown as { manageLibraries: () => Promise<void> }, 'manageLibraries').mockResolvedValue(undefined);

            const saved = await RunAsMetadataPush(() => action.Save());
            expect(saved).toBe(true);
            expect(action.CodeApprovalStatus).toBe('Pending');
            expect(action.CodeApprovedByUserID).toBeNull();
            expect(action.CodeApprovedAt).toBeNull();
        });
    });
});
