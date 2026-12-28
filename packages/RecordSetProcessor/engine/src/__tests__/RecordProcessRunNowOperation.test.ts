import { describe, it, expect, vi } from 'vitest';
import type { AuthorizationInfo, EntityInfo, IMetadataProvider, RemoteOpProgress, RemoteOpServerContext, UserInfo } from '@memberjunction/core';
import type { ProcessRunResult } from '@memberjunction/record-set-processor-base';
import { RecordProcessExecutor } from '../RecordProcessExecutor';
import { RecordProcessRunNowServerOperation } from '../operations/RecordProcessControlOperations';

function makeAuth(id: string, name: string, allowed: boolean, parentId: string | null = null): AuthorizationInfo {
    return {
        ID: id,
        Name: name,
        ParentID: parentId,
        IsActive: true,
        UserCanExecute: () => allowed,
    } as unknown as AuthorizationInfo;
}

class StubContext implements RemoteOpServerContext {
    public readonly provider: IMetadataProvider;
    public readonly user: UserInfo;
    public handle?: string;
    public emitProgress = (_progress: RemoteOpProgress): void => undefined;

    constructor(opts: {
        canRunProcesses?: boolean;
        canBulkQuick?: boolean;
        canBulkRules?: boolean;
        canBulkAiRules?: boolean;
        canHighVolume?: boolean;
        workType?: string;
        configJson?: string;
        isActive?: boolean;
        isMagicLinkAnonymous?: boolean;
        entityCanUpdate?: boolean;
    } = {}) {
        const canRunProcesses = opts.canRunProcesses ?? true;
        const authorizations: AuthorizationInfo[] = [
            makeAuth('auth-root', 'Record Processing', false),
            makeAuth('auth-run', 'Run Record Processes', canRunProcesses, 'auth-root'),
            makeAuth('auth-bulk', 'Bulk Edit', false),
            makeAuth('auth-quick', 'Bulk Edit: Quick', opts.canBulkQuick ?? false, 'auth-bulk'),
            makeAuth('auth-rules', 'Bulk Edit: Rules & Formulas', opts.canBulkRules ?? false, 'auth-bulk'),
            makeAuth('auth-ai', 'Bulk Edit: AI Rules', opts.canBulkAiRules ?? false, 'auth-bulk'),
            makeAuth('auth-hv', 'Bulk Edit: High Volume', opts.canHighVolume ?? false, 'auth-bulk'),
        ];
        this.user = {
            ID: 'user-1',
            Name: 'Tester',
            IsActive: opts.isActive ?? true,
            IsMagicLinkAnonymous: opts.isMagicLinkAnonymous ?? false,
            UserRoles: [{ RoleID: 'role-dev' }],
        } as unknown as UserInfo;
        const targetEntity = {
            ID: 'ent-contacts',
            Name: 'Contacts',
            AllowUpdateAPI: true,
            GetUserPermisions: () => ({ CanCreate: true, CanRead: true, CanUpdate: opts.entityCanUpdate ?? true, CanDelete: false }),
        } as unknown as EntityInfo;
        this.provider = {
            Authorizations: authorizations,
            EntityByID: (id: string) => (id === 'ent-contacts' ? targetEntity : undefined),
            GetEntityObject: vi.fn().mockResolvedValue({
                Load: vi.fn().mockResolvedValue(true),
                EntityID: 'ent-contacts',
                WorkType: opts.workType ?? 'Agent',
                Configuration: opts.configJson ?? JSON.stringify({ Rules: [{ TargetField: 'Status', Source: { Kind: 'static', Value: 'Active' } }] }),
            }),
        } as unknown as IMetadataProvider;
    }
}

describe('RecordProcess.RunNow: authorization enforcement (G2 + F-1)', () => {
    const done: ProcessRunResult = { ProcessRunID: 'run-1', Status: 'Completed', Total: 1, Processed: 1, Success: 1, Error: 0, Skipped: 0 };

    it('rejects callers lacking Run Record Processes on Agent/Action processes with FORBIDDEN', async () => {
        const runByID = vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockResolvedValue(done);
        const op = new RecordProcessRunNowServerOperation();
        const res = await op.ExecuteServer(
            { recordProcessID: 'rp-agent-1', scope: { Kind: 'records', RecordIDs: ['1'] } },
            new StubContext({ canRunProcesses: false, canBulkQuick: true, workType: 'Agent' }),
        );
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('FORBIDDEN');
        expect(runByID).not.toHaveBeenCalled();
    });

    it('parses canonical top-level FieldRuleSet ({"Rules":[...]}) and blocks Quick-only users on prompt, formula, stored-scope, over-cap, and scope-limited runs', async () => {
        const runByID = vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockResolvedValue(done);
        const op = new RecordProcessRunNowServerOperation();

        const promptConfig = JSON.stringify({
            Rules: [{ TargetField: 'Summary', Source: { Kind: 'prompt', Prompt: { PromptID: 'p-1' } } }],
        });
        const formulaConfig = JSON.stringify({
            Rules: [{ TargetField: 'Status', Source: { Kind: 'formula', Expression: "UPPER('active')" } }],
        });
        const staticConfig = JSON.stringify({
            Rules: [{ TargetField: 'Status', Source: { Kind: 'static', Value: 'Active' } }],
        });

        // Quick-only user on canonical prompt-rule process -> FORBIDDEN
        const promptDenied = await op.ExecuteServer(
            { recordProcessID: 'rp-prompt', scope: { Kind: 'records', RecordIDs: ['1'] } },
            new StubContext({ canRunProcesses: false, canBulkQuick: true, workType: 'FieldRules', configJson: promptConfig }),
        );
        expect(promptDenied.ResultCode).toBe('FORBIDDEN');

        // Quick-only user on canonical formula-rule process -> FORBIDDEN
        const formulaDenied = await op.ExecuteServer(
            { recordProcessID: 'rp-formula', scope: { Kind: 'records', RecordIDs: ['1'] } },
            new StubContext({ canRunProcesses: false, canBulkQuick: true, canBulkRules: false, workType: 'FieldRules', configJson: formulaConfig }),
        );
        expect(formulaDenied.ResultCode).toBe('FORBIDDEN');

        // Quick-only user with stored scope (no explicit records override) -> FORBIDDEN
        const storedScopeDenied = await op.ExecuteServer(
            { recordProcessID: 'rp-static' },
            new StubContext({ canRunProcesses: false, canBulkQuick: true, workType: 'FieldRules', configJson: staticConfig }),
        );
        expect(storedScopeDenied.ResultCode).toBe('FORBIDDEN');

        // Quick-only user exceeding 500-row cap -> FORBIDDEN
        const overCapIds = Array.from({ length: 501 }, (_, i) => `id-${i}`);
        const overCapDenied = await op.ExecuteServer(
            { recordProcessID: 'rp-static', scope: { Kind: 'records', RecordIDs: overCapIds } },
            new StubContext({ canRunProcesses: false, canBulkQuick: true, canHighVolume: false, workType: 'FieldRules', configJson: staticConfig }),
        );
        expect(overCapDenied.ResultCode).toBe('FORBIDDEN');

        // Scope-limited principal -> FORBIDDEN
        const scopedDenied = await op.ExecuteServer(
            { recordProcessID: 'rp-static', scope: { Kind: 'records', RecordIDs: ['1'] } },
            new StubContext({ canRunProcesses: false, canBulkQuick: true, isMagicLinkAnonymous: true, workType: 'FieldRules', configJson: staticConfig }),
        );
        expect(scopedDenied.ResultCode).toBe('FORBIDDEN');

        expect(runByID).not.toHaveBeenCalled();

        // Authorized Rules user with explicit records scope within cap -> ALLOWED
        const allowed = await op.ExecuteServer(
            { recordProcessID: 'rp-formula', scope: { Kind: 'records', RecordIDs: ['1', '2'] } },
            new StubContext({ canRunProcesses: false, canBulkQuick: true, canBulkRules: true, workType: 'FieldRules', configJson: formulaConfig }),
        );
        expect(allowed.Success).toBe(true);
    });
});

describe('RecordProcess.RunNow: the human-value switch', () => {
    const done: ProcessRunResult = { ProcessRunID: 'run-1', Status: 'Completed', Total: 1, Processed: 1, Success: 1, Error: 0, Skipped: 0 };

    it('keeps human values by default, and overwrites them only when the input asks', async () => {
        const runByID = vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockResolvedValue(done);
        const op = new RecordProcessRunNowServerOperation();
        const ctx = new StubContext();
        await op.ExecuteServer({ recordProcessID: 'rp-1' }, ctx);
        expect(runByID.mock.calls[0][1].OverwriteHumanValues).toBe(false);
        expect(runByID.mock.calls[0][1].Provider).toBe(ctx.provider);
        await op.ExecuteServer({ recordProcessID: 'rp-1', overwriteHumanValues: true }, ctx);
        expect(runByID.mock.calls[1][1].OverwriteHumanValues).toBe(true);
    });
});

describe('RecordProcess.RunNow: a dry run that a real run would be refused', () => {
    it('returns why the real run would be refused, from the run\'s WouldRefuse result', async () => {
        const refusal = 'Processor version v6 is not activated';
        const dry: ProcessRunResult = {
            ProcessRunID: 'run-2', Status: 'Completed', Total: 1, Processed: 1, Success: 1, Error: 0, Skipped: 0,
            WouldRefuse: refusal,
        };
        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockResolvedValue(dry);
        const out = await new RecordProcessRunNowServerOperation().ExecuteServer({ recordProcessID: 'rp-1', dryRun: true }, new StubContext());
        expect(out.Output?.wouldRefuse).toBe(refusal);
    });

    it('returns no refusal for a run that is not a refused dry run', async () => {
        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockResolvedValue({ ProcessRunID: 'run-3', Status: 'Completed', Total: 0, Processed: 0, Success: 0, Error: 0, Skipped: 0 });
        const out = await new RecordProcessRunNowServerOperation().ExecuteServer({ recordProcessID: 'rp-1' }, new StubContext());
        expect(out.Output?.wouldRefuse).toBeUndefined();
    });
});
