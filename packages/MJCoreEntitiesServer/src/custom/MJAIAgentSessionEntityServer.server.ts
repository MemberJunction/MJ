import { BaseEntity, ValidationResult } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { MJAIAgentSessionEntity } from '@memberjunction/core-entities';
import { CheckAnonymousOwnershipKeyChange } from './anonymousOwnershipKeyGuard';

/**
 * Server-side `MJ: AI Agent Sessions` entity.
 *
 * Keeps an anonymous visitor from re-pointing an existing session's `ConversationID` — the key an anonymous
 * visitor's realtime session is owned through. See {@link CheckAnonymousOwnershipKeyChange}. Uses the
 * synchronous `Validate()` so the rule runs on every save.
 */
@RegisterClass(BaseEntity, 'MJ: AI Agent Sessions')
export class MJAIAgentSessionEntityServer extends MJAIAgentSessionEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        const violation = CheckAnonymousOwnershipKeyChange(this, 'ConversationID');
        if (violation) {
            result.Errors.push(violation);
            result.Success = false;
        }
        return result;
    }
}
