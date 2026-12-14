import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { RegisterClass } from '@memberjunction/global';

import { SplitTestEngine } from '../SplitTestEngine';
import { BaseSplitTestAction } from './BaseSplitTestAction';

/**
 * Core Action: `"Split Tests: Get Results"`
 *
 * Returns the latest statistical rollup for a Split Test across all variants and goals,
 * including Bayesian probability-to-beat-best, frequentist p-values, credible intervals,
 * burn-in status, winner recommendation, and guardrail kill-switch state.
 */
@RegisterClass(BaseAction, 'Split Tests: Get Results')
export class GetSplitTestResultsAction extends BaseSplitTestAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    try {
      const splitTestId = this.GetStringParam(params, 'SplitTestID');
      const slug = this.GetStringParam(params, 'Slug');
      if (!splitTestId && !slug) {
        return this.MissingParameter('SplitTestID or Slug');
      }

      const options = this.BuildExecutionOptions(params);
      const result = await SplitTestEngine.Instance.GetResults(
        {
          SplitTestID: splitTestId,
          Slug: slug,
          RecomputeIfMissing: this.GetBooleanParam(params, 'RecomputeIfMissing', false),
          ForceRecompute: this.GetBooleanParam(params, 'ForceRecompute', false),
        },
        options,
      );

      this.AddOutputParam(params, 'Status', result.Status);
      this.AddOutputParam(params, 'WinnerVariantID', result.WinnerVariantID);
      this.AddOutputParam(params, 'KillReason', result.KillReason);
      this.AddOutputParam(params, 'Result', result);

      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Message: JSON.stringify(result),
      };
    } catch (error) {
      return this.HandleActionError('Split Tests: Get Results', error);
    }
  }
}
