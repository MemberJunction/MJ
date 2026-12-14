import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import type { MJSplitTestEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';

import { SplitTestEngine } from '../SplitTestEngine';
import {
  ValidateAudienceSourceParam,
  ValidateGoalsParam,
  ValidateSplitTestConfigParam,
  ValidateStratifyByFieldsParam,
  ValidateVariantsParam,
} from './actionParamValidators';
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

      const variantsParam = this.GetValidatedJsonParam(params, 'Variants', ValidateVariantsParam);
      if (!variantsParam.Provided) return this.MissingParameter('Variants');
      if (!variantsParam.Ok) return this.InvalidParameterMessage(variantsParam.Error);

      const goalsParam = this.GetValidatedJsonParam(params, 'Goals', ValidateGoalsParam);
      if (goalsParam.Provided && !goalsParam.Ok) return this.InvalidParameterMessage(goalsParam.Error);

      const audienceParam = this.GetValidatedJsonParam(params, 'AudienceSource', ValidateAudienceSourceParam);
      if (audienceParam.Provided && !audienceParam.Ok) return this.InvalidParameterMessage(audienceParam.Error);

      const configParam = this.GetValidatedJsonParam(params, 'Configuration', ValidateSplitTestConfigParam);
      if (configParam.Provided && !configParam.Ok) return this.InvalidParameterMessage(configParam.Error);

      const stratifyParam = this.GetValidatedJsonParam(params, 'StratifyByFields', ValidateStratifyByFieldsParam);
      if (stratifyParam.Provided && !stratifyParam.Ok) return this.InvalidParameterMessage(stratifyParam.Error);

      const holdoutPctParam = this.GetNumberParam(params, 'HoldoutPct');
      if (!holdoutPctParam.Ok) return this.InvalidParameterMessage(holdoutPctParam.Error);

      const holdoutCountParam = this.GetNumberParam(params, 'HoldoutCount');
      if (!holdoutCountParam.Ok) return this.InvalidParameterMessage(holdoutCountParam.Error);

      const attributionWindowParam = this.GetNumberParam(params, 'AttributionWindowHours');
      if (!attributionWindowParam.Ok) return this.InvalidParameterMessage(attributionWindowParam.Error);

      const minSampleSizeParam = this.GetNumberParam(params, 'MinSampleSizePerVariant');
      if (!minSampleSizeParam.Ok) return this.InvalidParameterMessage(minSampleSizeParam.Error);

      const confidenceThresholdParam = this.GetNumberParam(params, 'ConfidenceThreshold');
      if (!confidenceThresholdParam.Ok) return this.InvalidParameterMessage(confidenceThresholdParam.Error);

      const optionsRes = this.ResolveExecutionOptions(params);
      if (!optionsRes.Ok) return optionsRes.Result;

      const result = await SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: name,
          Slug: slug,
          Description: this.GetStringParam(params, 'Description'),
          SplitTestGroupID: this.GetStringParam(params, 'SplitTestGroupID'),
          TargetKind: targetKindParam.Value,
          OwnerEntityID: this.GetStringParam(params, 'OwnerEntityID'),
          OwnerRecordID: this.GetStringParam(params, 'OwnerRecordID'),
          AudienceSource: audienceParam.Provided ? audienceParam.Value : undefined,
          PartitionStrategy: partitionStrategyParam.Value,
          StratifyByFields: stratifyParam.Provided ? stratifyParam.Value : undefined,
          AllocationMode: allocationModeParam.Value,
          HoldoutPct: holdoutPctParam.Value,
          HoldoutCount: holdoutCountParam.Value,
          AttributionWindowHours: attributionWindowParam.Value,
          MinSampleSizePerVariant: minSampleSizeParam.Value,
          ConfidenceThreshold: confidenceThresholdParam.Value,
          Configuration: configParam.Provided ? configParam.Value : undefined,
          Status: statusParam.Value,
          ListCategoryID: this.GetStringParam(params, 'ListCategoryID'),
          Variants: variantsParam.Value,
          Goals: goalsParam.Provided ? goalsParam.Value : undefined,
        },
        optionsRes.Value,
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
