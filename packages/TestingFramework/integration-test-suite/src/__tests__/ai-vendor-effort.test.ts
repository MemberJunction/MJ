import { describe, it, expect } from 'vitest';
import { GetEffortCallUnavailableReason } from '../checks/ai-vendor-effort.checks.js';

describe('GetEffortCallUnavailableReason (IT114 / AVE2)', () => {
    it('returns null when the prompt call succeeded', () => {
        expect(GetEffortCallUnavailableReason('LMStudioLLM', { success: true })).toBeNull();
    });

    it('treats loopback ECONNREFUSED on local daemon drivers (LMStudioLLM, OllamaLLM) as unavailable/skipped', () => {
        expect(
            GetEffortCallUnavailableReason('LMStudioLLM', {
                success: false,
                errorMessage: 'Connection error: connect ECONNREFUSED 127.0.0.1:1234',
            }),
        ).toBe('local inference daemon is not running');

        expect(
            GetEffortCallUnavailableReason('OllamaLLM', {
                success: false,
                errorMessage: 'fetch failed (connect ECONNREFUSED localhost:11434)',
            }),
        ).toBe('local inference daemon is not running');

        expect(
            GetEffortCallUnavailableReason('LMStudioLLM', {
                success: false,
                errorMessage: 'Unable to connect to LM Studio server',
            }),
        ).toBe('local inference daemon is not running');
    });

    it('treats explicit loopback ECONNREFUSED as unavailable regardless of driver', () => {
        expect(
            GetEffortCallUnavailableReason('CustomLocalLLM', {
                success: false,
                errorMessage: 'connect ECONNREFUSED 127.0.0.1:8080',
            }),
        ).toBe('local inference daemon is not running');
    });

    it('still fails (returns null) on unexpected errors from cloud vendors', () => {
        expect(
            GetEffortCallUnavailableReason('OpenAILLM', {
                success: false,
                errorMessage: '400 Invalid parameter: reasoning_effort is unsupported',
            }),
        ).toBeNull();

        expect(
            GetEffortCallUnavailableReason('AnthropicLLM', {
                success: false,
                errorMessage: 'fetch failed: remote TLS handshake timeout',
            }),
        ).toBeNull();
    });

    it('preserves existing 404 and NoCredit skip reasons', () => {
        expect(
            GetEffortCallUnavailableReason('OpenAILLM', {
                success: false,
                errorMessage: '404 model does not exist',
            }),
        ).toBe('model unavailable at the vendor');

        expect(
            GetEffortCallUnavailableReason('GroqLLM', {
                success: false,
                errorMessage: 'insufficient_quota on account',
            }),
        ).toBe('account has no balance or quota');
    });
});
