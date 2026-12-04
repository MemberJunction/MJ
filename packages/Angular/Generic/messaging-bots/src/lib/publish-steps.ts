import type { MessagingBotFormValues } from './messaging-bot-form';

/** A step of the publish panel: 1 choose, 2 login, 3 app, 4 done. */
export type PublishStep = 1 | 2 | 3 | 4;

/** What the user publishes: the main bot or one agent bot. */
export type PublishChoice = { Kind: 'Main' } | { Kind: 'Agent'; AgentID: string };

/** The fields that step 2 shows. */
const LOGIN_FIELDS: readonly string[] = ['Name', 'AppID', 'TenantID', 'ClientSecret'];

/** The first step. A given agent skips the choice step. */
export function FirstPublishStep(agentID: string | null | undefined): PublishStep {
    return agentID ? 2 : 1;
}

function filled(value: string): boolean {
    return value.trim().length > 0;
}

/** True when the user can go on from the step. */
export function CanContinue(step: PublishStep, choice: PublishChoice | null, values: MessagingBotFormValues | null): boolean {
    switch (step) {
        case 1:
            return choice !== null;
        case 2:
            return values !== null && filled(values.AppID) && filled(values.TenantID) && filled(values.ClientSecret);
        case 3:
            return values !== null && values.Scopes.length > 0;
        default:
            return false;
    }
}

/** The step that shows the input of an error field. */
export function StepForField(field: string): PublishStep {
    return LOGIN_FIELDS.includes(field) ? 2 : 3;
}
