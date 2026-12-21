/**
 * Shared BaseLLM streaming/ChatResult conformance suite applied to SubQLLM.
 *
 * SubQLLM extends OpenAILLM targeting https://api.subq.ai/v1. subq.test.ts covers SubQ-specific
 * behavior (base URL, temperature normalization, tool calling, cached/reasoning token metrics,
 * registration, and error handling); this file runs the REAL OpenAILLM driver on the REAL BaseLLM
 * template method with only the OpenAI SDK client seam mocked.
 */
import {
    RunLLMConformanceSuite,
    CreateOpenAICompatibleSeamMock,
    OpenAICompatibleChatClient
} from '@memberjunction/unit-testing';
import { SubQLLM } from '../models/subq';

const seam = CreateOpenAICompatibleSeamMock();

RunLLMConformanceSuite({
    ProviderName: 'SubQ',
    SupportsStreaming: true,
    NonStreamingFailureMode: 'throws',
    CreateLLM: () => {
        const llm = new SubQLLM('conformance-test-key');
        (llm as unknown as { _openAI: OpenAICompatibleChatClient })._openAI = seam.Client;
        return llm;
    },
    ScriptNonStreamingSuccess: seam.ScriptNonStreamingSuccess,
    ScriptStreamingSuccess: seam.ScriptStreamingSuccess,
    ScriptFailure: seam.ScriptFailure,
    ScriptStreamingCancellation: seam.ScriptStreamingCancellation
});
