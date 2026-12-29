import {
    AgentResponseForm,
    type BaseAgentNextStep,
    ConversationUtility,
    type MJAIAgentRunStepEntityExtended,
    SanitizeUntrustedResponseForm,
    StampResponseFormAgentRequestId,
} from '@memberjunction/ai-core-plus';
import { LogWarning } from '@memberjunction/core';
import type { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import type { CreateFeedbackRequestInput } from '../AgentFeedbackCoordinator';

/** Minimal feedback coordinator surface needed when creating and stamping approval forms. */
export interface FeedbackTypeDetector {
    CreateFeedbackRequest(params: CreateFeedbackRequestInput): Promise<string | null>;
    DetectRequestTypeName?(responseForm?: AgentResponseForm): string;
}

/** Input shape required to compose a conversation message from a saved agent request. */
export interface AgentRequestMessageSource {
    ID?: string | null;
    Status: MJAIAgentRequestEntity['Status'];
    Response?: string | null;
    ResponseData?: string | null;
    ResponseSchema?: string | null;
}

/**
 * Validates and strips untrusted server-managed identifiers from an `ask_user.responseForm` argument.
 */
export function ValidateAndSanitizeAskUserResponseForm(
    form: unknown
): { form?: AgentResponseForm; retryError?: string } {
    if (!form || typeof form !== 'object' || Array.isArray(form)) {
        return {
            retryError: 'ask_user.responseForm must be an object (see the Response Forms section), or be omitted.',
        };
    }
    const candidate = form as Partial<AgentResponseForm>;
    const isApproval = candidate.variant === 'approval';
    if (candidate.questions !== undefined && !Array.isArray(candidate.questions)) {
        return {
            retryError:
                'ask_user.responseForm.questions must be an array of FormQuestion objects (see the Response Forms section).',
        };
    }
    if (!isApproval && (!Array.isArray(candidate.questions) || candidate.questions.length === 0)) {
        return {
            retryError:
                'ask_user.responseForm must be an object with a non-empty questions array (see the Response Forms section), or be omitted.',
        };
    }
    return {
        form: SanitizeUntrustedResponseForm({
            ...(candidate as AgentResponseForm),
            questions: Array.isArray(candidate.questions) ? candidate.questions : [],
        }),
    };
}

/**
 * Strips any untrusted LLM-provided `agentRequestId` on `decision.responseForm` in place.
 */
export function SanitizeStepResponseFormInPlace(decision: BaseAgentNextStep): AgentResponseForm | undefined {
    const sanitized = SanitizeUntrustedResponseForm(decision.responseForm);
    if (sanitized !== undefined) {
        decision.responseForm = sanitized;
    }
    return sanitized;
}

/**
 * Sanitizes any untrusted `responseForm`, delegates to `coordinator.CreateFeedbackRequest`,
 * and stamps the server-created `MJ: AI Agent Requests.ID` onto eligible non-Plan approval forms.
 */
export async function CreateAndStampFeedbackRequest(
    coordinator: FeedbackTypeDetector,
    createParams: CreateFeedbackRequestInput
): Promise<string | null> {
    SanitizeStepResponseFormInPlace(createParams.Decision);
    const requestId = await coordinator.CreateFeedbackRequest(createParams);
    if (requestId) {
        StampApprovalResponseFormIfEligible(createParams.Decision, createParams.StepEntity, requestId, coordinator);
    }
    return requestId;
}
/**
 * Stamps the authoritative server-created `MJ: AI Agent Requests.ID` onto `decision.responseForm`
 * when a non-Plan feedback request represents an approval gate.
 */
export function StampApprovalResponseFormIfEligible(
    decision: BaseAgentNextStep,
    stepEntity: Pick<MJAIAgentRunStepEntityExtended, 'StepType'>,
    requestId: string | null,
    coordinator?: FeedbackTypeDetector
): void {
    const form = SanitizeStepResponseFormInPlace(decision);
    if (
        requestId &&
        form &&
        stepEntity.StepType !== 'Plan' &&
        (form.variant === 'approval' || coordinator?.DetectRequestTypeName?.(form) === 'Approval')
    ) {
        decision.responseForm = StampResponseFormAgentRequestId(form, requestId);
    }
}

/**
 * Composes a user-facing conversation message from an answered `MJ: AI Agent Requests` row,
 * carrying structured form tokens and `ConfirmedApprovalRequestID` for approved requests.
 */
export function ComposeAgentRequestUserMessage(source: AgentRequestMessageSource): string {
    const parts: string[] = [];
    const isApproved = source.Status === 'Approved' && Boolean(source.ID);
    let includedStructuredForm = false;

    if (source.ResponseData) {
        try {
            const data = JSON.parse(source.ResponseData) as Record<string, unknown>;
            if (Object.keys(data).length > 0) {
                const schema = parseAgentRequestSchema(source);
                const fields = buildFormResponseFields(data, schema);
                const approvalMeta = buildApprovalResponseMeta(source, schema, isApproved);
                parts.push(ConversationUtility.CreateFormResponse('formSubmit', fields, schema?.title, approvalMeta));
                includedStructuredForm = true;
            }
        } catch {
            parts.push(source.ResponseData);
        }
    }

    if (source.Response) {
        parts.push(source.Response);
    }

    const statusPrefix =
        source.Status === 'Approved'
            ? source.ID && !includedStructuredForm
                ? `Approved (ConfirmedApprovalRequestID: ${source.ID}).`
                : 'Approved.'
            : source.Status === 'Rejected'
              ? 'Rejected.'
              : '';

    if (statusPrefix && parts.length > 0) {
        return `${statusPrefix}\n\n${parts.join('\n\n')}`;
    }
    return statusPrefix || parts.join('\n\n');
}

function buildApprovalResponseMeta(
    source: AgentRequestMessageSource,
    schema: AgentResponseForm | null,
    isApproved: boolean
) {
    const actionLabel = schema?.approval?.actionLabel;
    const targetSummary = schema?.approval?.targetSummary;
    if (isApproved && source.ID) {
        return {
            decision: 'approve' as const,
            ConfirmedApprovalRequestID: source.ID,
            ...(actionLabel ? { actionLabel } : {}),
            ...(targetSummary ? { targetSummary } : {}),
        };
    }
    if (source.Status === 'Rejected') {
        return {
            decision: 'reject' as const,
            ...(actionLabel ? { actionLabel } : {}),
            ...(targetSummary ? { targetSummary } : {}),
        };
    }
    return undefined;
}

function parseAgentRequestSchema(source: AgentRequestMessageSource): AgentResponseForm | null {
    let rawSchema: string | null | undefined;
    try {
        rawSchema = source.ResponseSchema;
    } catch {
        // Unhydrated entity stubs created via Object.create() lack BaseEntity field storage
        return null;
    }
    if (!rawSchema) return null;
    try {
        return JSON.parse(rawSchema) as AgentResponseForm;
    } catch (err: unknown) {
        LogWarning(
            `MJAIAgentRequestEntityServer: invalid ResponseSchema JSON on request ${source.ID}: ${
                err instanceof Error ? err.message : String(err)
            }`
        );
        return null;
    }
}

function buildFormResponseFields(
    data: Record<string, unknown>,
    schema: AgentResponseForm | null
): Array<{ name: string; value: unknown; label?: string; type?: string; displayValue?: string }> {
    return Object.entries(data)
        .filter(([, value]) => value != null && value !== '')
        .map(([key, value]) => {
            const question = schema?.questions.find((q) => q.id === key);
            const questionType = question
                ? typeof question.type === 'string'
                    ? question.type
                    : question.type.type
                : undefined;
            const displayValue =
                question && questionType && ['buttongroup', 'radio', 'dropdown', 'checkbox'].includes(questionType)
                    ? resolveChoiceLabel(question, value)
                    : undefined;
            return {
                name: key,
                value,
                label: question?.label || key,
                type: questionType,
                displayValue,
            };
        });
}

function resolveChoiceLabel(question: AgentResponseForm['questions'][number], value: unknown): string | undefined {
    if (typeof question.type !== 'object' || !('options' in question.type)) return undefined;
    const match = question.type.options.find((o) => String(o.value) === String(value));
    return match?.label;
}
