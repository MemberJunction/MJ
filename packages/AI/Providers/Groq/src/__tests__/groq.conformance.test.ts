/**
 * Shared BaseLLM streaming/ChatResult conformance suite applied to GroqLLM.
 *
 * Unlike groq.test.ts (which mocks @memberjunction/ai to unit-test driver internals), this file
 * runs the REAL BaseLLM template method end-to-end and mocks ONLY the vendor seam: the Groq SDK
 * client is replaced with a scriptable OpenAI-compatible fake at the exact surface the driver
 * calls (`client.chat.completions.create(body, { signal })`).
 * BaseLLM recognizes the seam's AbortError-named abort and the aborted signal as a cancellation.
 */
import {
    RunLLMConformanceSuite,
    CreateOpenAICompatibleSeamMock,
    OpenAICompatibleChatClient
} from '@memberjunction/unit-testing';
import { GroqLLM } from '../models/groq';

const seam = CreateOpenAICompatibleSeamMock();

RunLLMConformanceSuite({
    ProviderName: 'Groq',
    SupportsStreaming: true,
    NonStreamingFailureMode: 'throws',
    CreateLLM: () => {
        const llm = new GroqLLM('conformance-test-key');
        // Swap the private SDK client for the scriptable seam (same boundary the SDK owns).
        (llm as unknown as { _client: OpenAICompatibleChatClient })._client = seam.Client;
        return llm;
    },
    ScriptNonStreamingSuccess: seam.ScriptNonStreamingSuccess,
    ScriptStreamingSuccess: seam.ScriptStreamingSuccess,
    ScriptFailure: seam.ScriptFailure,
    ScriptStreamingCancellation: seam.ScriptStreamingCancellation
});
