/**
 * Shared BaseLLM streaming/ChatResult conformance suite applied to OpenAICompatibleLLM.
 */
import {
    RunLLMConformanceSuite,
    CreateOpenAICompatibleSeamMock,
    OpenAICompatibleChatClient
} from '@memberjunction/unit-testing';
import { OpenAICompatibleLLM } from '../models/openAICompatible';

const seam = CreateOpenAICompatibleSeamMock();

RunLLMConformanceSuite({
    ProviderName: 'OpenAICompatible',
    SupportsStreaming: true,
    NonStreamingFailureMode: 'throws',
    CreateLLM: () => {
        const llm = new OpenAICompatibleLLM('conformance-test-key', {
            BaseURL: 'https://api.subq.ai/v1',
            APIKeyEnvSuffix: 'SubQ',
        });
        (llm as unknown as { _openAI: OpenAICompatibleChatClient })._openAI = seam.Client;
        return llm;
    },
    ScriptNonStreamingSuccess: seam.ScriptNonStreamingSuccess,
    ScriptStreamingSuccess: seam.ScriptStreamingSuccess,
    ScriptFailure: seam.ScriptFailure,
    ScriptStreamingCancellation: seam.ScriptStreamingCancellation
});
