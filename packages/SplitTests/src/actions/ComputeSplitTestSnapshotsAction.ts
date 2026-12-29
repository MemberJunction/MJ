import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { RegisterClass } from '@memberjunction/global';

import { SplitTestEngine } from '../SplitTestEngine';
import { ValidateManualGoalMetricsParam } from './actionParamValidators';
import { BaseSplitTestAction } from './BaseSplitTestAction';

/**
 * Core Action: `"Split Tests: Compute Snapshots"`
 *
 * Recomputes statistical snapshots across all variants and goals for a Split Test,
 * excluding `IsMachineEvent = 1`, evaluating guardrail kill-switches, and updating
 * bandit weights once `MinSampleSizePerVariant` burn-in floors are cleared.
 */
@RegisterClass(BaseAction, 'Split Tests: Compute Snapshots')
export class ComputeSplitTestSnapshotsAction extends BaseSplitTestAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    try {
      const splitTestId = this.GetStringParam(params, 'SplitTestID');
      const slug = this.GetStringParam(params, 'Slug');
      if (!splitTestId && !slug) {
        return this.MissingParameter('SplitTestID or Slug');
      }

      const optionsRes = this.ResolveExecutionOptions(params);
      if (!optionsRes.Ok) return optionsRes.Result;
      const manualGoalMetricsParam = this.GetValidatedJsonParam(
        params,
        'ManualGoalMetrics',
        ValidateManualGoalMetricsParam,
      );
      if (manualGoalMetricsParam.Provided && !manualGoalMetricsParam.Ok) {
        return this.InvalidParameterMessage(manualGoalMetricsParam.Error);
      }

      const result = await SplitTestEngine.Instance.ComputeSnapshots(
        {
          SplitTestID: splitTestId,
          Slug: slug,
          ManualGoalMetrics: manualGoalMetricsParam.Provided ? manualGoalMetricsParam.Value : undefined,
        },
        optionsRes.Value,
      );

      this.AddOutputParam(params, 'Status', result.Status);
      this.AddOutputParam(params, 'Killed', result.Killed);
      this.AddOutputParam(params, 'KillReason', result.KillReason);
      this.AddOutputParam(params, 'Snapshots', result.Snapshots);
      this.AddOutputParam(params, 'Result', result);

      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Message: JSON.stringify(result),
      };
    } catch (error) {
      return this.HandleActionError(
        'Split Tests: Compute Snapshots',
        error instanceof Error ? error : String(error),
      );
    }
  }
}
