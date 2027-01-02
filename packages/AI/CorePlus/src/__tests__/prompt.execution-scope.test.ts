import { describe, it, expect } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { AIPromptParams, PickPromptExecutionScope } from '../prompt.types.js';

describe('PickPromptExecutionScope', () => {
  it('copies every field that decides who the prompt runs as and which credentials it spends', () => {
    const params = new AIPromptParams();
    params.contextUser = { ID: 'user-1' } as UserInfo;
    params.configurationId = 'config-1';
    params.apiKeys = [{ driverClass: 'GeminiLLM', apiKey: 'customer-key' }];
    params.APIKeyResolver = (driverClass: string) => (driverClass === 'OpenAILLM' ? 'run-key' : undefined);
    params.credentialId = 'credential-1';
    params.CredentialScope = 'RuntimeOnly';
    params.OmitResultAndMessagesInRunLog = true;
    params.piiPolicy = { Mode: 'Pseudonymize', VaultID: 'vault' };
    params.PrivacyRequirementID = 'privacy-1';
    params.InheritedPrivacyRequirementIDs = ['privacy-parent-1'];
    params.agentId = 'agent';
    params.agent = { RedactionModeID: 'mode' };
    params.conversationId = 'conversation';

    expect(PickPromptExecutionScope(params)).toEqual({
      contextUser: params.contextUser,
      provider: undefined,
      configurationId: 'config-1',
      apiKeys: params.apiKeys,
      APIKeyResolver: params.APIKeyResolver,
      credentialId: 'credential-1',
      CredentialScope: 'RuntimeOnly',
      OmitResultAndMessagesInRunLog: true,
      piiPolicy: params.piiPolicy,
      PrivacyRequirementID: 'privacy-1',
      InheritedPrivacyRequirementIDs: ['privacy-parent-1'],
      agentId: params.agentId,
      agent: params.agent,
      conversationId: params.conversationId,
    });
  });

  it('copies nothing else — the internal prompt sets its own prompt, data and parent run', () => {
    const params = new AIPromptParams();
    params.data = { anything: true };
    params.skipValidation = true;
    params.parentPromptRunId = 'parent-1';

    const scope = PickPromptExecutionScope(params);

    expect(Object.keys(scope).sort()).toEqual(
      ['APIKeyResolver', 'CredentialScope', 'InheritedPrivacyRequirementIDs', 'OmitResultAndMessagesInRunLog',
        'PrivacyRequirementID', 'agent', 'agentId', 'apiKeys', 'configurationId', 'contextUser',
        'conversationId', 'credentialId', 'piiPolicy', 'provider']
    );
  });
});
