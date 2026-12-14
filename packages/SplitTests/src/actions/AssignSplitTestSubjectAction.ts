import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import type { MJEngagementEventEntity, MJSplitTestAssignmentEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import type { SplitTestSubjectRef } from '@memberjunction/split-tests-client';

import { SplitTestEngine } from '../SplitTestEngine';
import { BaseSplitTestAction } from './BaseSplitTestAction';

/**
 * Core Action: `"Split Tests: Assign Subject"`
 *
 * Assigns a subject to a split test variant with sticky `(SplitTestID, SubjectKey)`
 * persistence, optional anonymous visitor promotion (`PromotedFromVisitorID`), and
 * HMAC-verified `?mj_stg=` cross-channel carryover token handling.
 */
@RegisterClass(BaseAction, 'Split Tests: Assign Subject')
export class AssignSplitTestSubjectAction extends BaseSplitTestAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    try {
      const splitTestId = this.GetStringParam(params, 'SplitTestID');
      const slug = this.GetStringParam(params, 'Slug');
      if (!splitTestId && !slug) {
        return this.MissingParameter('SplitTestID or Slug');
      }

      const subject = this.resolveSubjectFromParams(params);
      if (!subject) {
        return this.MissingParameter('Subject (or SubjectKind + VisitorID/EntityID+RecordID)');
      }

      const options = this.BuildExecutionOptions(params);
      const result = await SplitTestEngine.Instance.Assign(
        {
          SplitTestID: splitTestId,
          Slug: slug,
          Subject: subject,
          AnonymousVisitorID: this.GetStringParam(params, 'AnonymousVisitorID'),
          CarryoverToken: this.GetStringParam(params, 'CarryoverToken'),
          ThrowOnInvalidCarryoverToken: this.GetBooleanParam(params, 'ThrowOnInvalidCarryoverToken', false),
          RecordExposureImmediately: this.GetBooleanParam(params, 'RecordExposureImmediately', false),
          ExposureChannel: this.GetStringParam(params, 'ExposureChannel') as
            | MJEngagementEventEntity['Channel']
            | undefined,
          IsMachineEvent: this.GetBooleanParam(params, 'IsMachineEvent', false),
        },
        options,
      );

      this.AddOutputParam(params, 'AssignmentID', result.AssignmentID);
      this.AddOutputParam(params, 'VariantID', result.VariantID);
      this.AddOutputParam(params, 'VariantKey', result.VariantKey);
      this.AddOutputParam(params, 'CarryoverToken', result.CarryoverToken);
      this.AddOutputParam(params, 'Result', result);

      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Message: JSON.stringify(result),
      };
    } catch (error) {
      return this.HandleActionError('Split Tests: Assign Subject', error);
    }
  }

  private resolveSubjectFromParams(params: RunActionParams): SplitTestSubjectRef | null {
    const explicit = this.GetJsonParam<SplitTestSubjectRef>(params, 'Subject');
    if (explicit && explicit.SubjectKind) {
      return explicit;
    }
    const kind = this.GetStringParam(params, 'SubjectKind') as
      | MJSplitTestAssignmentEntity['SubjectKind']
      | undefined;
    if (!kind) {
      return null;
    }
    return {
      SubjectKind: kind,
      EntityID: this.GetStringParam(params, 'EntityID') ?? null,
      RecordID: this.GetStringParam(params, 'RecordID') ?? null,
      VisitorID: this.GetStringParam(params, 'VisitorID') ?? null,
    };
  }
}
