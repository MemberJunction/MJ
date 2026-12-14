import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import type {
  MJSplitTestEntity,
  MJSplitTestEntity_ISplitTestAudienceSource,
  MJSplitTestEntity_ISplitTestConfiguration,
} from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';

import { SplitTestEngine } from '../SplitTestEngine';
import type { CreateSplitTestGoalInput, CreateSplitTestVariantInput } from '../types';
import { BaseSplitTestAction } from './BaseSplitTestAction';

const ALLOWED_TARGET_KINDS: readonly MJSplitTestEntity['TargetKind'][] = [
  'Agent',
  'Checkout',
  'Custom',
  'Email',
  'Page',
  'Prompt',
  'Tour',
];

const ALLOWED_PARTITION_STRATEGIES: readonly MJSplitTestEntity['PartitionStrategy'][] = [
  'Random',
  'Stratified',
  'Thompson Sampling',
  'Upper Confidence Bound',
];

const ALLOWED_ALLOCATION_MODES: readonly MJSplitTestEntity['AllocationMode'][] = [
  'Fixed Count',
  'Percentage',
];

const ALLOWED_STATUSES: readonly MJSplitTestEntity['Status'][] = [
  'Completed',
  'Draft',
  'Killed',
  'Paused',
  'Promoted',
  'Running',
  'Scheduled',
];

/**
 * Core Action: `"Split Tests: Create And Partition"`
 *
 * Creates a Split Test, its Variants and Goals, optionally resolves and deterministically
 * stratifies an `AudienceSource`, and writes back materialized variant and holdout `MJ: Lists`.
 */
@RegisterClass(BaseAction, 'Split Tests: Create And Partition')
export class CreateAndPartitionSplitTestAction extends BaseSplitTestAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    try {
      const name = this.GetStringParam(params, 'Name');
      const slug = this.GetStringParam(params, 'Slug');
      const targetKindParam = this.GetAllowedStringParam(params, 'TargetKind', ALLOWED_TARGET_KINDS);
      const partitionStrategyParam = this.GetAllowedStringParam(
        params,
        'PartitionStrategy',
        ALLOWED_PARTITION_STRATEGIES,
      );
      const allocationModeParam = this.GetAllowedStringParam(params, 'AllocationMode', ALLOWED_ALLOCATION_MODES);
      const statusParam = this.GetAllowedStringParam(params, 'Status', ALLOWED_STATUSES);
      const variants = this.GetJsonParam<CreateSplitTestVariantInput[]>(params, 'Variants');

      if (!name) return this.MissingParameter('Name');
      if (!slug) return this.MissingParameter('Slug');
      if (targetKindParam.InvalidValue !== undefined) {
        return this.InvalidParameter('TargetKind', targetKindParam.InvalidValue, ALLOWED_TARGET_KINDS);
      }
      if (!targetKindParam.Value) return this.MissingParameter('TargetKind');
      if (partitionStrategyParam.InvalidValue !== undefined) {
        return this.InvalidParameter(
          'PartitionStrategy',
          partitionStrategyParam.InvalidValue,
          ALLOWED_PARTITION_STRATEGIES,
        );
      }
      if (allocationModeParam.InvalidValue !== undefined) {
        return this.InvalidParameter('AllocationMode', allocationModeParam.InvalidValue, ALLOWED_ALLOCATION_MODES);
      }
      if (statusParam.InvalidValue !== undefined) {
        return this.InvalidParameter('Status', statusParam.InvalidValue, ALLOWED_STATUSES);
      }
      if (!variants || variants.length === 0) return this.MissingParameter('Variants');

      const options = this.BuildExecutionOptions(params);
      const result = await SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: name,
          Slug: slug,
          Description: this.GetStringParam(params, 'Description'),
          SplitTestGroupID: this.GetStringParam(params, 'SplitTestGroupID'),
          TargetKind: targetKindParam.Value,
          OwnerEntityID: this.GetStringParam(params, 'OwnerEntityID'),
          OwnerRecordID: this.GetStringParam(params, 'OwnerRecordID'),
          AudienceSource: this.GetJsonParam<MJSplitTestEntity_ISplitTestAudienceSource>(params, 'AudienceSource'),
          PartitionStrategy: partitionStrategyParam.Value,
          StratifyByFields: this.GetJsonParam<string[]>(params, 'StratifyByFields'),
          AllocationMode: allocationModeParam.Value,
          HoldoutPct: this.GetNumberParam(params, 'HoldoutPct'),
          HoldoutCount: this.GetNumberParam(params, 'HoldoutCount'),
          AttributionWindowHours: this.GetNumberParam(params, 'AttributionWindowHours'),
          MinSampleSizePerVariant: this.GetNumberParam(params, 'MinSampleSizePerVariant'),
          ConfidenceThreshold: this.GetNumberParam(params, 'ConfidenceThreshold'),
          Configuration: this.GetJsonParam<MJSplitTestEntity_ISplitTestConfiguration>(params, 'Configuration'),
          Status: statusParam.Value,
          ListCategoryID: this.GetStringParam(params, 'ListCategoryID'),
          Variants: variants,
          Goals: this.GetJsonParam<CreateSplitTestGoalInput[]>(params, 'Goals'),
        },
        options,
      );

      this.AddOutputParam(params, 'SplitTestID', result.SplitTestID);
      this.AddOutputParam(params, 'VariantListIDs', result.VariantListIDs);
      this.AddOutputParam(params, 'HoldoutListID', result.HoldoutListID);
      this.AddOutputParam(params, 'Result', result);

      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Message: JSON.stringify(result),
      };
    } catch (error) {
      return this.HandleActionError('Split Tests: Create And Partition', error);
    }
  }
}
