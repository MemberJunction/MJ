import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseEntityResult, ValidationResult } from '@memberjunction/core';
import type { UserInfo } from '@memberjunction/core';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: unknown) => target,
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

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { Instance: { Config: vi.fn().mockResolvedValue(true) } },
}));

vi.mock('@memberjunction/doc-utils', () => ({
    DocumentationEngine: { Instance: { Config: vi.fn().mockResolvedValue(true) } },
}));

interface StubField {
    Name: string;
    Dirty: boolean;
    OldValue?: unknown;
}

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    class StubRemoteOperationEntity {
        public ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
        public Name = 'Test Op';
        public OperationKey = 'Test.Op';
        public GenerationType: 'AI' | 'Default' | 'Manual' = 'AI';
        public CodeLocked = false;
        public IsSaved = true;
        public Code: string | null = 'return { ok: true };';
        public Libraries: string | null = null;
        public CodeComments: string | null = null;
        public CodeApprovalStatus: 'Approved' | 'Pending' | 'Rejected' = 'Pending';
        public CodeApprovedByUserID: string | null = null;
        public CodeApprovedAt: Date | null = null;
        public ExposureTier: 'Internal' | 'AuthenticatedExternal' | 'PublicAnonymous' = 'Internal';
        public SideEffectClass: 'Read' | 'Write' | 'Admin' = 'Write';
        public RequiresSystemUser = false;
        public OperatorExposureOverride: 'Internal' | 'AuthenticatedExternal' | 'PublicAnonymous' | null = null;
        public OperatorIsInvokableOverride: boolean | null = null;
        public OperatorMaxCallsPerMinuteOverride: number | null = null;
        public LibrariesObject: unknown = null;
        public ContextCurrentUser: UserInfo | null = null;
        public EntityInfo = { ID: 'ent-ro', Name: 'MJ: Remote Operations' };
        public PrimaryKey = {
            ToWhereClause: () => `ID='${this.ID}'`,
            ToConcatenatedString: () => `ID|${this.ID}`,
        };
        public ResultHistory: BaseEntityResult[] = [];
        public get LatestResult(): BaseEntityResult | undefined {
            return this.ResultHistory[this.ResultHistory.length - 1];
        }
        public RegisterResultHistoryEntry(r: BaseEntityResult): void {
            this.ResultHistory.push(r);
        }
        public ProviderToUse = {
            BeginTransaction: vi.fn().mockResolvedValue(true),
            CommitTransaction: vi.fn().mockResolvedValue(true),
            RollbackTransaction: vi.fn().mockResolvedValue(true),
        };
        public RunViewProviderToUse = {
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        };

        protected fields = new Map<string, StubField>();

        public GetFieldByName(name: string): StubField | undefined {
            return this.fields.get(name);
        }

        public SetFieldDirty(name: string, dirty: boolean, oldValue?: unknown): void {
            this.fields.set(name, { Name: name, Dirty: dirty, OldValue: oldValue });
        }

        public Validate(): ValidationResult {
            const r = new ValidationResult();
            r.Success = true;
            return r;
        }

        public async Save(): Promise<boolean> {
            return true;
        }

        public async Delete(): Promise<boolean> {
            return true;
        }
    }
    return {
        ...actual,
        MJRemoteOperationEntity: StubRemoteOperationEntity,
    };
});

import { MJRemoteOperationEntityServer } from '../custom/MJRemoteOperationEntityServer.server';
import { RunAsMetadataPush } from '../custom/seededMetadataPush';

const OWNER_A = { ID: '11111111-1111-1111-1111-111111111111', Type: 'Owner' } as unknown as UserInfo;
const OWNER_B = { ID: '22222222-2222-2222-2222-222222222222', Type: 'Owner' } as unknown as UserInfo;
const NON_OWNER = { ID: '33333333-3333-3333-3333-333333333333', Type: 'User' } as unknown as UserInfo;

function setDirty(op: MJRemoteOperationEntityServer, name: string, dirty: boolean, oldValue?: unknown): void {
    (op as unknown as { SetFieldDirty: (n: string, d: boolean, o?: unknown) => void }).SetFieldDirty(name, dirty, oldValue);
}

function getRunViewMock(op: MJRemoteOperationEntityServer): ReturnType<typeof vi.fn> {
    return (op as unknown as { RunViewProviderToUse: { RunView: ReturnType<typeof vi.fn> } }).RunViewProviderToUse.RunView;
}

describe('MJRemoteOperationEntityServer security & governance rules', () => {
    let op: MJRemoteOperationEntityServer;

    beforeEach(() => {
        op = new MJRemoteOperationEntityServer({} as never, null);
        op.ContextCurrentUser = OWNER_A;
        op.IsSaved = true;
        op.GenerationType = 'AI';
        op.Code = 'return { ok: true };';
        op.CodeApprovalStatus = 'Pending';
    });

    it('blocks non-Owner writes to Code, Libraries, CodeApprovalStatus, ExposureTier, ReplayOnly, and Delete', async () => {
        op.ContextCurrentUser = NON_OWNER;
        setDirty(op, 'Code', true);

        const validation = op.Validate();
        expect(validation.Success).toBe(false);
        expect(validation.Errors[0].Message).toContain('Only an Owner');

        expect(await op.Save()).toBe(false);
        expect(await op.Save({ ReplayOnly: true })).toBe(false);
        expect(await op.Delete()).toBe(false);
    });

    it('resets CodeApprovalStatus to Pending and clears approver stamps when Code or Libraries change even if Approved is sent', async () => {
        getRunViewMock(op).mockResolvedValue({
            Success: true,
            Results: [
                {
                    GenerationType: 'AI',
                    Code: 'return { ok: true };',
                    Libraries: null,
                    CodeApprovalStatus: 'Approved',
                    CodeApprovedByUserID: OWNER_B.ID,
                    CodeApprovedAt: '2026-01-01T00:00:00.000Z',
                    OperatorExposureOverride: null,
                    OperatorIsInvokableOverride: null,
                    OperatorMaxCallsPerMinuteOverride: null,
                },
            ],
        });

        op.Code = 'return { hacked: true };';
        setDirty(op, 'Code', true, 'return { ok: true };');
        op.CodeApprovalStatus = 'Approved'; // attempt to preserve Approved while modifying Code
        op.CodeApprovedByUserID = OWNER_B.ID;

        expect(await op.Save()).toBe(true);
        expect(op.CodeApprovalStatus).toBe('Pending');
        expect(op.CodeApprovedByUserID).toBeNull();
        expect(op.CodeApprovedAt).toBeNull();
    });

    it('blocks self-approval via MJ: Record Changes and allows second-party Owner approval with server-side stamp', async () => {
        // Author (OWNER_A) attempts to self-approve -> refused
        getRunViewMock(op)
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ GenerationType: 'AI', Code: 'return 1;', Libraries: null, CodeApprovalStatus: 'Pending', CodeApprovedByUserID: null, CodeApprovedAt: null }],
            })
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ UserID: OWNER_A.ID, Type: 'Create', ChangesJSON: null }],
            });

        op.ContextCurrentUser = OWNER_A;
        op.CodeApprovalStatus = 'Approved';
        await expect(op.Save()).rejects.toThrow(/Self-approval is not permitted/i);

        // Second-party Owner (OWNER_B) approves -> succeeds with server-stamped OWNER_B
        getRunViewMock(op)
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ GenerationType: 'AI', Code: 'return 1;', Libraries: null, CodeApprovalStatus: 'Pending', CodeApprovedByUserID: null, CodeApprovedAt: null }],
            })
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ UserID: OWNER_A.ID, Type: 'Update', ChangesJSON: JSON.stringify({ Code: { OldValue: 'a', NewValue: 'b' } }) }],
            });

        op.ContextCurrentUser = OWNER_B;
        op.CodeApprovalStatus = 'Approved';
        op.CodeApprovedByUserID = 'forged-user-id'; // must be overwritten server-side
        expect(await op.Save()).toBe(true);
        expect(op.CodeApprovalStatus).toBe('Approved');
        expect(op.CodeApprovedByUserID).toBe(OWNER_B.ID);
        expect(op.CodeApprovedAt).toBeInstanceOf(Date);
    });

    it('preserves sync-exempt Operator*Override columns during metadata push (mj sync push)', async () => {
        getRunViewMock(op).mockResolvedValue({
            Success: true,
            Results: [
                {
                    GenerationType: 'Manual',
                    Code: null,
                    Libraries: null,
                    CodeApprovalStatus: 'Approved',
                    CodeApprovedByUserID: null,
                    CodeApprovedAt: null,
                    OperatorExposureOverride: 'Internal',
                    OperatorIsInvokableOverride: false,
                    OperatorMaxCallsPerMinuteOverride: 15,
                },
            ],
        });

        op.GenerationType = 'Manual';
        op.Code = null;
        op.CodeApprovalStatus = 'Approved';
        op.OperatorExposureOverride = null;
        op.OperatorIsInvokableOverride = null;
        op.OperatorMaxCallsPerMinuteOverride = null;

        const saved = await RunAsMetadataPush(() => op.Save());
        expect(saved).toBe(true);
        expect(op.OperatorExposureOverride).toBe('Internal');
        expect(op.OperatorIsInvokableOverride).toBe(false);
        expect(op.OperatorMaxCallsPerMinuteOverride).toBe(15);
    });

    it('rejects PublicAnonymous operations with Admin SideEffectClass or RequiresSystemUser=true', () => {
        op.ExposureTier = 'PublicAnonymous';
        op.SideEffectClass = 'Admin';
        op.RequiresSystemUser = true;
        const val = op.Validate();
        expect(val.Success).toBe(false);
        expect(val.Errors).toHaveLength(2);
    });

    it('rejects non-canonical enum casing in Validate() for SQL Server / PostgreSQL parity (L25)', () => {
        op.ExposureTier = 'internal' as unknown as MJRemoteOperationEntityServer['ExposureTier'];
        op.SideEffectClass = 'read' as unknown as MJRemoteOperationEntityServer['SideEffectClass'];
        op.DefaultAuditLevel = 'always' as unknown as MJRemoteOperationEntityServer['DefaultAuditLevel'];
        const val = op.Validate();
        expect(val.Success).toBe(false);
        expect(val.Errors.map((e) => e.Source)).toEqual(
            expect.arrayContaining(['ExposureTier', 'SideEffectClass', 'DefaultAuditLevel']),
        );
    });

    it('resets CodeApprovalStatus to Pending when metadata push modifies Code on an approved row (M8)', async () => {
        getRunViewMock(op).mockResolvedValue({
            Success: true,
            Results: [
                {
                    GenerationType: 'AI',
                    Code: 'return { v: 1 };',
                    Libraries: null,
                    CodeApprovalStatus: 'Approved',
                    CodeApprovedByUserID: OWNER_B.ID,
                    CodeApprovedAt: '2026-01-01T00:00:00.000Z',
                },
            ],
        });

        op.ContextCurrentUser = OWNER_A;
        op.IsSaved = true;
        op.GenerationType = 'AI';
        op.Code = 'return { v: 2 };';
        op.CodeApprovalStatus = 'Approved';
        setDirty(op, 'Code', true, 'return { v: 1 };');

        const saved = await RunAsMetadataPush(() => op.Save());
        expect(saved).toBe(true);
        expect(op.CodeApprovalStatus).toBe('Pending');
        expect(op.CodeApprovedByUserID).toBeNull();
        expect(op.CodeApprovedAt).toBeNull();

        // Repeated metadata push with unchanged Code and Approved in JSON MUST keep Pending (never Approved with null attribution).
        getRunViewMock(op).mockResolvedValue({
            Success: true,
            Results: [
                {
                    GenerationType: 'AI',
                    Code: 'return { v: 2 };',
                    Libraries: null,
                    CodeApprovalStatus: 'Pending',
                    CodeApprovedByUserID: null,
                    CodeApprovedAt: null,
                },
            ],
        });
        setDirty(op, 'Code', false);
        op.CodeApprovalStatus = 'Approved';
        const savedAgain = await RunAsMetadataPush(() => op.Save());
        expect(savedAgain).toBe(true);
        expect(op.CodeApprovalStatus).toBe('Pending');
        expect(op.CodeApprovedByUserID).toBeNull();
        expect(op.CodeApprovedAt).toBeNull();

        // Stored Approved row with ApproverID but NULL CodeApprovedAt MUST also downgrade to Pending (M8).
        getRunViewMock(op).mockResolvedValue({
            Success: true,
            Results: [
                {
                    GenerationType: 'AI',
                    Code: 'return { v: 2 };',
                    Libraries: null,
                    CodeApprovalStatus: 'Approved',
                    CodeApprovedByUserID: OWNER_B.ID,
                    CodeApprovedAt: null,
                },
            ],
        });
        op.CodeApprovalStatus = 'Approved';
        const savedMissingTs = await RunAsMetadataPush(() => op.Save());
        expect(savedMissingTs).toBe(true);
        expect(op.CodeApprovalStatus).toBe('Pending');
        expect(op.CodeApprovedByUserID).toBeNull();
        expect(op.CodeApprovedAt).toBeNull();
    });

    it('reports unverifiable authorship history accurately on opaque Update rows instead of misattributing self-approval (L28)', async () => {
        getRunViewMock(op)
            .mockResolvedValueOnce({
                Success: true,
                Results: [
                    {
                        GenerationType: 'AI',
                        Code: 'return { ok: true };',
                        Libraries: null,
                        CodeApprovalStatus: 'Pending',
                        CodeApprovedByUserID: null,
                        CodeApprovedAt: null,
                    },
                ],
            })
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ UserID: OWNER_B.ID, Type: 'Update', ChangesJSON: null }],
            });

        op.ContextCurrentUser = OWNER_B;
        op.IsSaved = true;
        op.GenerationType = 'AI';
        op.Code = 'return { ok: true };';
        op.CodeApprovalStatus = 'Approved';

        await expect(op.Save()).rejects.toThrow(/Cannot verify code authorship history.*missing field-level ChangesJSON/i);
    });
});
