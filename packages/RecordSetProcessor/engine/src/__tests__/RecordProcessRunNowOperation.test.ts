import { describe, it, expect, vi } from 'vitest';
import type { AuthorizationInfo, IMetadataProvider, RemoteOpProgress, RemoteOpServerContext, UserInfo } from '@memberjunction/core';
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

/** A server context supplying an authorized developer user and metadata provider. */
class StubContext implements RemoteOpServerContext {
    public readonly provider: IMetadataProvider;
    public readonly user: UserInfo;
    public handle?: string;
    public emitProgress = (_progress: RemoteOpProgress): void => undefined;

    constructor(opts: {
        canRunProcesses?: boolean;
        canBulkQuick?: boolean;
        canBulkRules?: boolean;
        workType?: string;
        configJson?: string;
        isActive?: boolean;
    } = {}) {
        const canRunProcesses = opts.canRunProcesses ?? true;
        const authorizations: AuthorizationInfo[] = [
            makeAuth('auth-root', 'Record Processing', false),
            makeAuth('auth-run', 'Run Record Processes', canRunProcesses, 'auth-root'),
            makeAuth('auth-bulk', 'Bulk Edit', false),
            makeAuth('auth-quick', 'Bulk Edit: Quick', opts.canBulkQuick ?? false, 'auth-bulk'),
            makeAuth('auth-rules', 'Bulk Edit: Rules & Formulas', opts.canBulkRules ?? false, 'auth-bulk'),
            makeAuth('auth-ai', 'Bulk Edit: AI Rules', false, 'auth-bulk'),
        ];
        this.user = {
            ID: 'user-1',
            Name: 'Tester',
            IsActive: opts.isActive ?? true,
            UserRoles: [{ RoleID: 'role-dev' }],
        } as unknown as UserInfo;
        this.provider = {
            Authorizations: authorizations,
            GetEntityObject: vi.fn().mockResolvedValue({
                Load: vi.fn().mockResolvedValue(true),
                WorkType: opts.workType ?? 'Agent',
                Configuration: opts.configJson ?? '{}',
            }),
        } as unknown as IMetadataProvider;
    }
}

describe('RecordProcess.RunNow: authorization enforcement (G2)', () => {
    const done: ProcessRunResult = { ProcessRunID: 'run-1', Status: 'Completed', Total: 1, Processed: 1, Success: 1, Error: 0, Skipped: 0 };

    it('rejects callers lacking Run Record Processes authorization on Agent/Action processes with FORBIDDEN', async () => {
        const runByID = vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockResolvedValue(done);
        const op = new RecordProcessRunNowServerOperation();
        const res = await op.ExecuteServer(
            { recordProcessID: 'rp-agent-1' },
            new StubContext({ canRunProcesses: false, canBulkQuick: true, workType: 'Agent' }),
        );
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('FORBIDDEN');
        expect(runByID).not.toHaveBeenCalled();
    });

    it('allows FieldRules templates for users holding matching Bulk Edit capability, while blocking formula rules for Quick-only users', async () => {
        vi.spyOn(RecordProcessExecutor.prototype, 'RunByID').mockResolvedValue(done);
        const op = new RecordProcessRunNowServerOperation();

        const formulaConfig = JSON.stringify({
            RuleSet: { Rules: [{ TargetField: 'Status', Source: { Kind: 'formula', Expression: "UPPER('active')" } }] },
        });
        const denied = await op.ExecuteServer(
            { recordProcessID: 'rp-fr-1' },
            new StubContext({ canRunProcesses: false, canBulkQuick: true, canBulkRules: false, workType: 'FieldRules', configJson: formulaConfig }),
        );
        expect(denied.Success).toBe(false);
        expect(denied.ResultCode).toBe('FORBIDDEN');

        const allowed = await op.ExecuteServer(
            { recordProcessID: 'rp-fr-1' },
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
