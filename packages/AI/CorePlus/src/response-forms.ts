/**
 * @fileoverview Type definitions for agent response forms.
 *
 * This module contains type definitions for collecting structured user input
 * through forms in agent-UI interactions. Agents can request information from
 * users using various question types (text, numbers, dates, choices) and the
 * UI will render appropriate input controls.
 *
 * @module @memberjunction/ai-core-plus
 * @author MemberJunction.com
 * @since 2.116.0
 */

/**
 * Form definition for collecting structured user input.
 *
 * Agents can return this in their response to request information from users.
 * The UI will render the form appropriately based on complexity:
 * - Single question with buttongroup/radio and no title → Simple button UI
 * - Everything else → Full form with title, validation, and submit button
 *
 * @example Simple choice (renders as buttons)
 * ```json
 * {
 *   "questions": [
 *     {
 *       "id": "choice",
 *       "label": "Which customer?",
 *       "type": {
 *         "type": "buttongroup",
 *         "options": [
 *           { "value": "cust-123", "label": "Acme Corp" },
 *           { "value": "cust-456", "label": "Acme Industries" }
 *         ]
 *       }
 *     }
 *   ]
 * }
 * ```
 *
 * @example Full form
 * ```json
 * {
 *   "title": "New Customer",
 *   "submitLabel": "Create Customer",
 *   "questions": [
 *     {
 *       "id": "name",
 *       "label": "Company Name",
 *       "type": { "type": "text", "placeholder": "Acme Corp" },
 *       "required": true
 *     },
 *     {
 *       "id": "revenue",
 *       "label": "Annual Revenue",
 *       "type": { "type": "currency", "prefix": "$" },
 *       "helpText": "Estimated annual revenue in USD"
 *     }
 *   ]
 * }
 * ```
 */
/**
 * Visual and behavioral rendering variant for an AgentResponseForm ('default' or 'approval').
 */
export type AgentResponseFormVariant = 'default' | 'approval';

/**
 * Approval card metadata when AgentResponseForm.variant is 'approval'.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface AgentApprovalFormMetadata {
    /** Short label describing the gated action (e.g., "Send Email" or "Enable Weekly Review"). */
    actionLabel?: string;

    /** Concise summary of the target, recipient, or key parameters being approved. */
    targetSummary?: string;

    /** Custom positive button label (default: "Approve"). */
    approveLabel?: string;

    /** Custom decline button label (default: "Reject"). */
    rejectLabel?: string;

    /** Server-stamped MJ: AI Agent Requests ID (set automatically by server — omit when authoring). */
    agentRequestId?: string;
}

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface AgentResponseForm {
    /** Optional visual variant ('default' for standard inputs or 'approval' for an approval card) */
    variant?: AgentResponseFormVariant;

    /** Optional title shown at top of form */
    title?: string;

    /** Optional description/instructions for the form */
    description?: string;

    /** Optional custom label for submit button (default: "Submit") */
    submitLabel?: string;

    /** Optional approval card metadata when variant is 'approval' */
    approval?: AgentApprovalFormMetadata;

    /** Array of questions to ask the user */
    questions: FormQuestion[];
}

/**
 * A single question in a response form.
 *
 * Each question has an ID (used as the key in the response object),
 * a label, a type (determines which input control to render), and
 * optional validation/help text.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FormQuestion {
    /**
     * Unique identifier for this question within the form.
     * Used as the key in the response object returned to the agent.
     */
    id: string;

    /**
     * Label text displayed to the user.
     * Should be clear and concise (e.g., "Company Name", "Industry").
     */
    label: string;

    /**
     * Question type configuration.
     * Determines which input control is rendered and validation rules.
     */
    type: FormQuestionType;

    /**
     * Whether this question must be answered.
     * Default: false
     */
    required?: boolean;

    /**
     * Default value to pre-populate the input.
     * Type should match the question type.
     */
    defaultValue?: any;

    /**
     * Optional help text shown below the input.
     * Use for clarification or examples (e.g., "Estimated annual revenue in USD").
     */
    helpText?: string;

    /**
     * Optional width hint for the input field.
     * Controls the visual width of the input control:
     * - 'narrow': ~150-200px (numbers, dates, times, short codes)
     * - 'medium': ~250-350px (names, cities, phone numbers)
     * - 'wide': ~400-500px (email, URLs, button groups, radio, checkbox)
     * - 'full': 100% width (textarea, search fields)
     * - 'auto': Auto-size based on content (dropdowns)
     *
     * Default behavior (if not specified):
     * - textarea: 'full'
     * - number/currency/date/time: 'narrow'
     * - buttongroup/radio/checkbox: 'wide' (with wrapping)
     * - dropdown: 'auto'
     * - email: 'wide'
     * - text: 'medium'
     */
    widthHint?: 'narrow' | 'medium' | 'wide' | 'full' | 'auto';
}

/**
 * Union type of all supported question types.
 * Each type has specific configuration options.
 */
export type FormQuestionType =
    | TextQuestionType
    | NumberQuestionType
    | DateQuestionType
    | ChoiceQuestionType
    | SliderQuestionType
    | DateRangeQuestionType
    | TimeQuestionType;

/**
 * Text input question types.
 * Supports single-line text, multi-line textarea, and email validation.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TextQuestionType {
    /**
     * Type of text input:
     * - 'text': Single-line text input
     * - 'textarea': Multi-line text input
     * - 'email': Email validation applied
     */
    type: 'text' | 'textarea' | 'email';

    /** Optional placeholder text shown in empty input */
    placeholder?: string;

    /** Maximum number of characters allowed */
    maxLength?: number;

    /**
     * Textarea only: when true, the UI renders the current value as formatted
     * Markdown (headings, lists, bold, tables, code) with an Edit toggle that
     * swaps to the raw textarea. Used for rich agent-authored content the human
     * reviews more than types — e.g. the Plan Mode approval form.
     */
    markdown?: boolean;
}

/**
 * Numeric input question types.
 * Supports plain numbers and formatted currency.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NumberQuestionType {
    /**
     * Type of numeric input:
     * - 'number': Plain numeric input
     * - 'currency': Formatted as currency with optional prefix/suffix
     */
    type: 'number' | 'currency';

    /** Minimum allowed value */
    min?: number;

    /** Maximum allowed value */
    max?: number;

    /** Optional prefix for display (e.g., "$" for currency) */
    prefix?: string;

    /** Optional suffix for display (e.g., "USD", "kg") */
    suffix?: string;
}

/**
 * Date/time input question types.
 * Supports date-only and date-time pickers.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DateQuestionType {
    /**
     * Type of date input:
     * - 'date': Date-only picker
     * - 'datetime': Date and time picker
     */
    type: 'date' | 'datetime';
}

/**
 * Choice selection question types.
 * Supports various UI presentations of a list of options.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ChoiceQuestionType {
    /**
     * Type of choice UI:
     * - 'buttongroup': Horizontal button group (for 2-4 options)
     * - 'radio': Vertical radio button list (for 2-6 options)
     * - 'dropdown': Dropdown list (for 5+ options)
     * - 'checkbox': Multiple checkboxes (for multiple selections)
     */
    type: 'buttongroup' | 'radio' | 'dropdown' | 'checkbox';

    /** Array of available options */
    options: FormOption[];

    /**
     * Whether multiple selections are allowed.
     * Only applies to 'checkbox' type.
     * Default: false
     */
    multiple?: boolean;
}

/**
 * A single option in a choice question.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FormOption {
    /**
     * Value returned when this option is selected.
     * Can be string, number, or boolean.
     */
    value: string | number | boolean;

    /**
     * Label text displayed to the user.
     */
    label: string;

    /**
     * Optional icon to display with the option.
     * Should be a Font Awesome class (e.g., "fa-user", "fa-building").
     */
    icon?: string;
}

/**
 * Slider input for numeric ranges.
 * Provides visual control for selecting values within a range.
 * Useful for ratings, percentages, volumes, or any bounded numeric input.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SliderQuestionType {
    /**
     * Type identifier for slider input.
     */
    type: 'slider';

    /**
     * Minimum value on the slider scale.
     */
    min: number;

    /**
     * Maximum value on the slider scale.
     */
    max: number;

    /**
     * Step increment for the slider.
     * Default: 1
     */
    step?: number;

    /**
     * Optional unit suffix displayed with the value (e.g., '%', 'kg', 'miles').
     */
    suffix?: string;
}

/**
 * Date range input for selecting start and end dates.
 * Returns an object with 'start' and 'end' date properties.
 * Useful for project durations, availability periods, reporting ranges.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DateRangeQuestionType {
    /**
     * Type identifier for date range input.
     */
    type: 'daterange';
}

/**
 * Time-only input (no date component).
 * For scheduling, business hours, appointment times, etc.
 * Returns time in 'HH:mm' format.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TimeQuestionType {
    /**
     * Type identifier for time input.
     */
    type: 'time';
}

/**
 * Returns `true` when `form` should be presented as a distinct inline Approval Card
 * (`variant === 'approval'` or linked to a server-stamped `approval.agentRequestId`).
 */
export function IsApprovalResponseForm(form: AgentResponseForm | null | undefined): boolean {
    if (!form) {
        return false;
    }
    if (form.variant === 'approval') {
        return true;
    }
    return typeof form.approval?.agentRequestId === 'string' && form.approval.agentRequestId.trim().length > 0;
}

/**
 * Strips untrusted server-owned fields (specifically any LLM-supplied `approval.agentRequestId`)
 * and normalizes `questions` into a fresh copy before server persistence or emission.
 */
export function SanitizeUntrustedResponseForm(
    form: AgentResponseForm | null | undefined
): AgentResponseForm | undefined {
    if (!form || typeof form !== 'object') {
        return undefined;
    }

    const sanitized: AgentResponseForm = {
        ...form,
        questions: Array.isArray(form.questions) ? [...form.questions] : [],
    };

    if (form.variant !== undefined) {
        if (form.variant === 'approval' || form.variant === 'default') {
            sanitized.variant = form.variant;
        } else {
            delete sanitized.variant;
        }
    }

    if (form.approval && typeof form.approval === 'object') {
        const { agentRequestId: _untrustedRequestId, ...trustedApproval } = form.approval;
        if (Object.keys(trustedApproval).length > 0) {
            sanitized.approval = { ...trustedApproval };
        } else {
            delete sanitized.approval;
        }
    } else {
        delete sanitized.approval;
    }

    return sanitized;
}

/**
 * Returns a sanitized copy of `form` with the server-verified `MJ: AI Agent Requests.ID`
 * stamped at `form.approval.agentRequestId`. Any prior untrusted `agentRequestId` is replaced.
 */
export function StampResponseFormAgentRequestId(
    form: AgentResponseForm | null | undefined,
    agentRequestId: string
): AgentResponseForm | undefined {
    const base = SanitizeUntrustedResponseForm(form);
    if (!base) {
        return undefined;
    }
    const trimmedId = typeof agentRequestId === 'string' ? agentRequestId.trim() : '';
    if (!trimmedId) {
        return base;
    }
    return {
        ...base,
        approval: {
            ...(base.approval ?? {}),
            agentRequestId: trimmedId,
        },
    };
}
