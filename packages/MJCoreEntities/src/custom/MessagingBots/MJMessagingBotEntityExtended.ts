import { BaseEntity, ValidationErrorInfo, ValidationErrorType, type ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJMessagingBotEntity } from '../../generated/entity_subclasses';
import { MessagingBotFieldProblems } from './messaging-bot-rules';

/**
 * `MJ: Messaging Bots` with format checks of `AppID` (by platform) and `Path`. Runs on both tiers, so saves from
 * the generic entity form are checked too.
 */
@RegisterClass(BaseEntity, 'MJ: Messaging Bots')
export class MJMessagingBotEntityExtended extends MJMessagingBotEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        for (const problem of MessagingBotFieldProblems({ Platform: this.Platform, AppID: this.AppID, Path: this.Path })) {
            result.Errors.push(new ValidationErrorInfo(problem.Field, problem.Message, null, ValidationErrorType.Failure));
        }
        result.Success = result.Errors.every((error) => error.Type !== ValidationErrorType.Failure);
        return result;
    }
}
