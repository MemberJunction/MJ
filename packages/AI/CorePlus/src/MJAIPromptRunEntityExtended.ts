import { RegisterClass, ParseJSONRecursive, ParseJSONOptions } from '@memberjunction/global';
import { BaseEntity } from '@memberjunction/core';
import { MJAIPromptRunEntity } from '@memberjunction/core-entities';
import { ChatMessage } from '@memberjunction/ai';
import { IsTemplateDataCaptureMode, type TemplateDataCaptureMode, type TemplateDataShape } from './prompt-run-messages.types';

/**
 * Tracks how a malformed JSON response was repaired during prompt execution.
 * Stored transiently on the prompt run entity and persisted into ValidationSummary JSON.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface JSONRepairInfo {
    /** Whether the JSON was repaired */
    repaired: true;
    /** Which repair strategy succeeded */
    method: 'JSON5' | 'LexicalEscaping' | 'AIRepair';
    /** The original JSON parse error message */
    originalError: string;
    /** First 200 characters of the raw LLM output (for diagnostics) */
    rawOutputPrefix: string;
    /** The prompt run ID of the repair prompt execution (AI repair only) */
    repairPromptRunId?: string;
    /**
     * Offsets escaped by the lexical repair, in fix order (LexicalEscaping only).
     *
     * Recorded because that repair infers intent: it assumes a quote inside a string value was
     * meant to be escaped. That is nearly always right, but it is a judgment, so it should never
     * be invisible. A rising count here means model output is drifting and the prompt likely
     * needs attention.
     */
    repairedOffsets?: number[];
}

/** The template-data capture fields of a stored `Messages` object. */
interface TemplateDataCaptureFields {
    dataCapture: TemplateDataCaptureMode | null;
    dataShape: TemplateDataShape | null;
    dataCaptureNote: string | null;
}

/**
 * Reads the capture fields from the plain `JSON.parse` result of `Messages`, so a note that ends in JSON
 * stays as written. The shape and note count only with a known capture marker.
 */
function readTemplateDataCaptureFields(parsed: unknown): TemplateDataCaptureFields {
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { dataCapture: null, dataShape: null, dataCaptureNote: null };
    }
    const stored = parsed as Record<string, unknown>;
    const marker = typeof stored.dataCapture === 'string' ? stored.dataCapture : null;
    const dataCapture = IsTemplateDataCaptureMode(marker) ? marker : null;
    return {
        dataCapture,
        dataShape: dataCapture && stored.dataShape && typeof stored.dataShape === 'object' ? stored.dataShape as TemplateDataShape : null,
        dataCaptureNote: dataCapture && typeof stored.dataCaptureNote === 'string' ? stored.dataCaptureNote : null,
    };
}

/**
 * Extended MJAIPromptRunEntity class with helper methods for extracting
 * conversation messages and data from the stored JSON.
 */
@RegisterClass(BaseEntity, 'MJ: AI Prompt Runs')
export class MJAIPromptRunEntityExtended extends MJAIPromptRunEntity {
    /**
     * Transient property to carry JSON repair info from attemptJSONRepair
     * to the ValidationSummary persistence step. Not saved to the database directly —
     * it is serialized into the ValidationSummary JSON field.
     */
    public _jsonRepairInfo: JSONRepairInfo | null = null;
    
    /**
     * Parses and extracts all message data from the Messages field.
     * This uses the exact logic from the AI Prompt Run form component.
     * @returns Object containing chatMessages, inputData, formattedMessages, formattedData,
     * and the stored template-data capture fields dataCapture, dataShape and dataCaptureNote
     */
    public ParseMessagesData(): {
        chatMessages: ChatMessage[];
        inputData: any | null;
        formattedMessages: string;
        formattedData: string;
        /** Capture mode stored with the run; null for runs saved before capture modes existed. */
        dataCapture: TemplateDataCaptureMode | null;
        /** Key sizes of the template inputs, stored in `None` mode. */
        dataShape: TemplateDataShape | null;
        /** Why a `Referenced` run stored `Full`, or why a run stored no template data (its capture step failed). */
        dataCaptureNote: string | null;
    } {
        const parseOptions: ParseJSONOptions = {
            extractInlineJson: true,
            maxDepth: 100,
            debug: false
        };

        let chatMessages: ChatMessage[] = [];
        let inputData: any = null;
        let formattedMessages: string = '';
        let formattedData: string = '';
        let dataCapture: TemplateDataCaptureMode | null = null;
        let dataShape: TemplateDataShape | null = null;
        let dataCaptureNote: string | null = null;

        // Format messages with recursive JSON parsing
        if (this.Messages) {
            try {
                const parsed = JSON.parse(this.Messages);
                const recursivelyParsed = ParseJSONRecursive(parsed, parseOptions);
                formattedMessages = JSON.stringify(recursivelyParsed, null, 2);
                
                // Extract messages array and data
                if (Array.isArray(recursivelyParsed)) {
                    // A TOP-LEVEL ARRAY *is* the chat-message list — the realtime co-agent (and any caller
                    // that records turns directly) stores Messages as a plain ChatMessage[] with no
                    // { messages, data } wrapper. Without this branch those runs render "No chat messages
                    // found" even though the turns are right there in the Raw view. No data context exists
                    // in this shape, so inputData stays null.
                    chatMessages = recursivelyParsed as ChatMessage[];
                } else if (recursivelyParsed && typeof recursivelyParsed === 'object') {
                    // Extract chat messages if they exist
                    if (recursivelyParsed.messages && Array.isArray(recursivelyParsed.messages)) {
                        chatMessages = recursivelyParsed.messages as ChatMessage[];
                    } else {
                        chatMessages = [];
                    }

                    // Extract data object if it exists
                    if (recursivelyParsed.data) {
                        inputData = recursivelyParsed.data;
                        formattedData = JSON.stringify(recursivelyParsed.data, null, 2);
                    } else {
                        inputData = null;
                        formattedData = '';
                    }

                    ({ dataCapture, dataShape, dataCaptureNote } = readTemplateDataCaptureFields(parsed));
                }
            } catch {
                formattedMessages = this.Messages;
                chatMessages = [];
                inputData = null;
                formattedData = '';
                dataCapture = null;
                dataShape = null;
                dataCaptureNote = null;
            }
        } else {
            formattedMessages = '';
            chatMessages = [];
            inputData = null;
            formattedData = '';
            dataCapture = null;
            dataShape = null;
            dataCaptureNote = null;
        }

        return {
            chatMessages,
            inputData,
            formattedMessages,
            formattedData,
            dataCapture,
            dataShape,
            dataCaptureNote
        };
    }
    
    /**
     * Extracts just the chat messages from the stored Messages JSON field.
     * @returns Array of ChatMessage objects, or empty array if no messages found
     */
    public GetChatMessages(): ChatMessage[] {
        const { chatMessages } = this.ParseMessagesData();
        return chatMessages;
    }

    /**
     * Extracts the data context from the stored Messages JSON field.
     * @returns The data object if found, or null
     */
    public GetDataContext(): any | null {
        const { inputData } = this.ParseMessagesData();
        return inputData;
    }

    /**
     * Formats the Messages field for display with proper JSON formatting.
     * @returns Formatted JSON string
     */
    public GetFormattedMessages(): string {
        const { formattedMessages } = this.ParseMessagesData();
        return formattedMessages;
    }

    /**
     * Formats the Result field for display with proper JSON formatting.
     * Uses exact logic from AI Prompt Run form.
     * @returns Formatted JSON string
     */
    public GetFormattedResult(): string {
        if (!this.Result) {
            return '';
        }

        const parseOptions: ParseJSONOptions = {
            extractInlineJson: true,
            maxDepth: 100,
            debug: false
        };

        try {
            const parsed = JSON.parse(this.Result);
            const recursivelyParsed = ParseJSONRecursive(parsed, parseOptions);
            return JSON.stringify(recursivelyParsed, null, 2);
        } catch {
            return this.Result;
        }
    }

    /**
     * Extracts the system prompt from the chat messages.
     * This is useful for re-running prompts with the exact same system prompt.
     * @returns The system prompt content if found, or null
     */
    public GetSystemPrompt(): string | null {
        const messages = this.GetChatMessages();
        
        // Find the first system message
        const systemMessage = messages.find(msg => msg.role === 'system');
        
        if (!systemMessage) {
            return null;
        }
        
        // Handle different content types
        if (typeof systemMessage.content === 'string') {
            return systemMessage.content;
        } else if (Array.isArray(systemMessage.content)) {
            // If content is an array of content blocks, extract text content
            const textBlocks = systemMessage.content.filter(block => block.type === 'text');
            if (textBlocks.length > 0) {
                return textBlocks.map(block => block.content).join('\n');
            }
        }
        
        return null;
    }
}