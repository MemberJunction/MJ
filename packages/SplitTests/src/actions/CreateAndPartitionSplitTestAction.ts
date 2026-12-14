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
      const targetKind = this.GetStringParam(params, 'TargetKind') as MJSplitTestEntity['TargetKind'] | undefined;
      const variants = this.GetJsonParam<CreateSplitTestVariantInput[]>(params, 'Variants');

      if (!name) return this.MissingParameter('Name');
      if (!slug) return this.MissingParameter('Slug');
      if (!targetKind) return this.MissingParameter('TargetKind');
      if (!variants || variants.length === 0) return this.MissingParameter('Variants');

      const options = this.BuildExecutionOptions(params);
      const result = await SplitTestEngine.Instance.CreateAndPartition(
        {
          Name: name,
          Slug: slug,
          Description: this.GetStringParam(params, 'Description'),
          SplitTestGroupID: this.GetStringParam(params, 'SplitTestGroupID'),
          TargetKind: targetKind,
          OwnerEntityID: this.GetStringParam(params, 'OwnerEntityID'),
          OwnerRecordID: this.GetStringParam(params, 'OwnerRecordID'),
          AudienceSource: this.GetJsonParam<MJSplitTestEntity_ISplitTestAudienceSource>(params, 'AudienceSource'),
          PartitionStrategy: this.GetStringParam(params, 'PartitionStrategy') as
            | MJSplitTestEntity['PartitionStrategy']
            | undefined,
          StratifyByFields: this.GetJsonParam<string[]>(params, 'StratifyByFields'),
          AllocationMode: this.GetStringParam(params, 'AllocationMode') as
            | MJSplitTestEntity['AllocationMode']
            | undefined,
          HoldoutPct: this.GetNumberParam(params, 'HoldoutPct'),
          HoldoutCount: this.GetNumberParam(params, 'HoldoutCount'),
          AttributionWindowHours: this.GetNumberParam(params, 'AttributionWindowHours'),
          MinSampleSizePerVariant: this.GetNumberParam(params, 'MinSampleSizePerVariant'),
          ConfidenceThreshold: this.GetNumberParam(params, 'ConfidenceThreshold'),
          Configuration: this.GetJsonParam<MJSplitTestEntity_ISplitTestConfiguration>(params, 'Configuration'),
          Status: this.GetStringParam(params, 'Status') as MJSplitTestEntity['Status'] | undefined,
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
