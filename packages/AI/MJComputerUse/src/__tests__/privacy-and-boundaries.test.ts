import { describe, expect, it, vi } from 'vitest';
import { ComputerUseAction } from '../action/ComputerUseAction.js';
import { MJRunComputerUseParams } from '../types/mj-params.js';
import { ComputerUseResult } from '@memberjunction/computer-use';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';

describe('Phase 0B · MJComputerUse data boundaries (G7, G18)', () => {
    it('PrivateMode forces PersistStepMedia=false, OmitResultAndMessagesInRunLog=true, and omits FinalScreenshot from Action outputs', () => {
        const action = new ComputerUseAction();
        const inputParams: ActionParam[] = [
            { Name: 'Goal', Value: 'Check customer plan', Type: 'Input' },
            { Name: 'PrivateMode', Value: true, Type: 'Input' },
        ];
        const runActionParams = {
            Action: {} as RunActionParams['Action'],
            ContextUser: {} as RunActionParams['ContextUser'],
            Filters: [],
            Params: inputParams,
        } as unknown as RunActionParams;

        // BuildRunParams should propagate PrivateMode -> OmitResultAndMessagesInRunLog & PersistStepMedia=false
        const built: MJRunComputerUseParams = (
            action as unknown as { BuildRunParams(p: RunActionParams): MJRunComputerUseParams }
        ).BuildRunParams(runActionParams);

        expect(built.PrivateMode).toBe(true);
        expect(built.OmitResultAndMessagesInRunLog).toBe(true);
        expect(built.PersistStepMedia).toBe(false);
        expect(built.OmitMediaInOutput).toBe(true);

        // mapToActionResult MUST omit FinalScreenshot and sanitize Error secrets when PrivateMode is enabled
        const result = new ComputerUseResult();
        result.Success = false;
        result.Status = 'Error';
        result.TotalSteps = 1;
        result.FinalUrl = 'https://portal.example.com/c17';
        result.FinalScreenshot = 'BASE64_PRIVATE_FRAME_CANARY_999';
        result.Error = {
            Message: 'Failed at https://portal.example.com/auth?token=CANARY_SECRET_123 with data:image/png;base64,AAAA',
            Category: 'BrowserCrash',
        };

        const mapped = (
            action as unknown as {
                mapToActionResult(r: ComputerUseResult, p: RunActionParams): { Success: boolean; Params?: ActionParam[] };
            }
        ).mapToActionResult(result, runActionParams);

        const outputParams = mapped.Params ?? [];
        const screenshotParam = outputParams.find((p) => p.Name === 'FinalScreenshot');
        expect(screenshotParam).toBeUndefined();
        const errParam = outputParams.find((p) => p.Name === 'Error');
        expect(String(errParam?.Value ?? '')).not.toContain('CANARY_SECRET_123');
        expect(String(errParam?.Value ?? '')).not.toContain('data:image/png;base64');
        expect(vi.isMockFunction(vi.fn())).toBe(true);
    });
});
