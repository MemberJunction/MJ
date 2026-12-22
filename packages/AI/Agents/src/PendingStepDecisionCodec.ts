import {
    ToRunawayJsonValue,
    type BaseAgentNextStep,
    type CheckpointMessageRecord,
    type PendingLoopCursorState,
    type PendingStepDecision,
    type RunawayJsonObject,
    type RunawaySerializable,
} from '@memberjunction/ai-core-plus';
import type { ChatMessage } from '@memberjunction/ai';
import { IsPlainObject } from '@memberjunction/global';

function toTemplateParamsRecord(raw?: RunawayJsonObject): Record<string, string> | undefined {
    if (!raw) {
        return undefined;
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
        out[k] = typeof v === 'string' ? v : JSON.stringify(v);
    }
    return out;
}

/** Converts a persisted {@link PendingStepDecision} back into the {@link BaseAgentNextStep} it was made from. */
export function DecodePendingStepDecision(decision?: PendingStepDecision | null): BaseAgentNextStep | null {
    if (!decision) {
        return null;
    }
    const restoredSubAgentTpl = toTemplateParamsRecord(decision.subAgent?.templateParameters);
    const restored: BaseAgentNextStep = {
        step: decision.step as BaseAgentNextStep['step'],
        terminate: decision.terminate,
        ...(decision.previousPayload !== undefined ? { previousPayload: decision.previousPayload } : {}),
        ...(decision.newPayload !== undefined ? { newPayload: decision.newPayload } : {}),
        ...(decision.message !== undefined ? { message: decision.message } : {}),
        ...(decision.errorMessage !== undefined ? { errorMessage: decision.errorMessage } : {}),
        ...(decision.retryReason !== undefined ? { retryReason: decision.retryReason } : {}),
        ...(decision.retryInstructions !== undefined ? { retryInstructions: decision.retryInstructions } : {}),
        ...(decision.reasoning !== undefined ? { reasoning: decision.reasoning } : {}),
        ...(decision.actions ? {
            actions: decision.actions.map((a) => ({
                name: a.name,
                params: a.params,
            })),
        } : {}),
        ...(decision.subAgent ? {
            subAgent: {
                name: decision.subAgent.name,
                message: decision.subAgent.message,
                ...(restoredSubAgentTpl ? { templateParameters: restoredSubAgentTpl } : {}),
                terminateAfter: Boolean(decision.subAgent.terminateAfter),
            },
        } : {}),
        ...(decision.subAgents ? {
            subAgents: decision.subAgents.map((s) => {
                const tpl = toTemplateParamsRecord(s.templateParameters);
                return {
                    name: s.name,
                    message: s.message,
                    ...(tpl ? { templateParameters: tpl } : {}),
                    terminateAfter: Boolean(s.terminateAfter),
                };
            }),
        } : {}),
        ...(decision.forEach ? { forEach: decision.forEach } : {}),
        ...(decision.while ? { while: decision.while } : {}),
        ...(decision.priorStepResult !== undefined ? { priorStepResult: decision.priorStepResult } : {}),
        ...(decision.payloadChangeRequest ? { payloadChangeRequest: decision.payloadChangeRequest as BaseAgentNextStep['payloadChangeRequest'] } : {}),
    };
    return restored;
}

/** Converts the next step of a paused run into the JSON form stored in its checkpoint. */
export function EncodePendingStepDecision(
    nextStep?: BaseAgentNextStep | null,
    loopCursor?: PendingLoopCursorState | null,
): PendingStepDecision | null {
    if (!nextStep) {
        return null;
    }
    const rawPayloadChange = nextStep.payloadChangeRequest
        ? ToRunawayJsonValue(nextStep.payloadChangeRequest as RunawaySerializable)
        : null;
    return {
        step: String(nextStep.step),
        terminate: Boolean(nextStep.terminate),
        ...(nextStep.previousPayload !== undefined
            ? { previousPayload: ToRunawayJsonValue(nextStep.previousPayload as RunawaySerializable) }
            : {}),
        ...(nextStep.newPayload !== undefined
            ? { newPayload: ToRunawayJsonValue(nextStep.newPayload as RunawaySerializable) }
            : {}),
        ...(nextStep.message !== undefined ? { message: nextStep.message } : {}),
        ...(nextStep.errorMessage !== undefined ? { errorMessage: nextStep.errorMessage } : {}),
        ...(nextStep.retryReason !== undefined ? { retryReason: nextStep.retryReason } : {}),
        ...(nextStep.retryInstructions !== undefined ? { retryInstructions: nextStep.retryInstructions } : {}),
        ...(nextStep.reasoning !== undefined ? { reasoning: nextStep.reasoning } : {}),
        ...(Array.isArray(nextStep.actions) ? {
            actions: nextStep.actions.map((a) => {
                const serializedParams = ToRunawayJsonValue(a.params as RunawaySerializable);
                return {
                    name: a.name,
                    params: IsPlainObject(serializedParams) ? (serializedParams as RunawayJsonObject) : {},
                };
            }),
        } : {}),
        ...(nextStep.subAgent ? {
            subAgent: {
                name: nextStep.subAgent.name,
                message: nextStep.subAgent.message,
                ...(nextStep.subAgent.templateParameters ? {
                    templateParameters: ((): RunawayJsonObject => {
                        const serialized = ToRunawayJsonValue(nextStep.subAgent!.templateParameters as RunawaySerializable);
                        return IsPlainObject(serialized) ? (serialized as RunawayJsonObject) : {};
                    })(),
                } : {}),
                ...(nextStep.subAgent.terminateAfter !== undefined ? { terminateAfter: nextStep.subAgent.terminateAfter } : {}),
            },
        } : {}),
        ...(Array.isArray(nextStep.subAgents) ? {
            subAgents: nextStep.subAgents.map((s) => ({
                name: s.name,
                message: s.message,
                ...(s.templateParameters ? {
                    templateParameters: ((): RunawayJsonObject => {
                        const serialized = ToRunawayJsonValue(s.templateParameters as RunawaySerializable);
                        return IsPlainObject(serialized) ? (serialized as RunawayJsonObject) : {};
                    })(),
                } : {}),
                ...(s.terminateAfter !== undefined ? { terminateAfter: s.terminateAfter } : {}),
            })),
        } : {}),
        ...(nextStep.forEach ? { forEach: nextStep.forEach } : {}),
        ...(nextStep.while ? { while: nextStep.while } : {}),
        ...(nextStep.priorStepResult !== undefined
            ? { priorStepResult: ToRunawayJsonValue(nextStep.priorStepResult as RunawaySerializable) }
            : {}),
        ...(IsPlainObject(rawPayloadChange) ? { payloadChangeRequest: rawPayloadChange as RunawayJsonObject } : {}),
        ...(loopCursor ? { LoopCursor: loopCursor } : {}),
    };
}

/** Converts conversation messages into the records stored in a checkpoint. */
export function EncodeCheckpointMessages(messages: readonly ChatMessage[]): CheckpointMessageRecord[] {
    return messages.map((m) => ({
        Role: m.role,
        Content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
    }));
}

/** Converts the message records of a checkpoint back into conversation messages. */
export function DecodeCheckpointMessages(records: readonly CheckpointMessageRecord[]): ChatMessage[] {
    return records.map((r) => ({ role: r.Role, content: r.Content }));
}
