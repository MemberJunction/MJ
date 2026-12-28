import type { WorkflowDraftStep, WorkflowObject } from './types.js';

function object(value: WorkflowDraftStep['Configuration']): WorkflowObject {
    const parsed: WorkflowObject = typeof value === 'string' ? JSON.parse(value) : value ?? {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid rollback configuration.');
    return parsed;
}

/** Normalize the legacy flat rollback controls while retaining mappings, retry and idempotence settings. */
export function ReadWorkflowCompensation(value: WorkflowDraftStep['Configuration']): WorkflowObject {
    const config = object(value);
    const nested = config.compensation;
    if (nested != null && (typeof nested !== 'object' || Array.isArray(nested))) {
        throw new Error('Invalid compensation. Expected a JSON object.');
    }
    const compensation = { ...nested };
    if (typeof config.compensationActionId === 'string' && config.compensationActionId.trim()) {
        compensation.compensationActionId ??= config.compensationActionId.trim();
    }
    if (typeof config.compensationFailurePolicy === 'string') {
        compensation.onCompensationFailure ??= config.compensationFailurePolicy;
    }
    return compensation;
}

/** An explicit step opt-in also supports the standalone editor, which can only persist step rows. */
export function WithWorkflowCompensation(value: WorkflowDraftStep['Configuration'], changes: WorkflowObject): WorkflowObject {
    const config = object(value);
    const compensation = { ...ReadWorkflowCompensation(config), ...changes };
    const result = { ...config };
    delete result.compensationActionId;
    delete result.compensationFailurePolicy;
    if (Object.hasOwn(changes, 'compensationActionId')) delete compensation.compensationActionName;
    if (!compensation.compensationActionId) delete compensation.compensationActionId;
    if (compensation.compensationActionId || compensation.compensationActionName) {
        result.failurePolicy = 'CompensateCompleted';
    } else {
        delete result.failurePolicy;
        delete compensation.onCompensationFailure;
    }
    if (Object.keys(compensation).length) result.compensation = compensation;
    else delete result.compensation;
    return result;
}
