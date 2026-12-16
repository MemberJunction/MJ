import '@angular/compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PermissionConstrainedError } from '@memberjunction/core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import type { MJAIAgentConfigurationEntity, MJAISkillEntity, MJConversationDetailEntity } from '@memberjunction/core-entities';
import { MessageItemComponent } from '../lib/components/message/message-item.component';

interface MentionTestPayload {
  type: 'agent' | 'user' | 'entity' | 'query' | 'record' | 'skill';
  id: string;
  name: string;
  configId?: string;
  config?: string | number | Record<string, string>;
  entityName?: string | number | Record<string, string>;
}

interface AgentStub {
  ID: string;
  Name?: string | null;
  IconClass?: string | null;
  LogoURL?: string | null;
}

interface MessageItemInternals {
  renderMentionHTML(
    content: MentionTestPayload,
    agents: AgentStub[],
    users: Array<{ ID: string; Name?: string | null }>,
    citationIndex?: number
  ): string;
  engineAgentInfo: { name: string; iconClass: string; role: string } | null;
  mentionAutocomplete: {
    getAvailableEntities(): Array<{ ID: string; DisplayNameOrName: string; Icon?: string }>;
    getAvailableQueries(): Array<{ ID: string; Name: string }>;
    getQueriesEntityIcon(): string;
  };
  ProviderToUse: {
    EntityByName?(name: string): { DisplayNameOrName?: string; Icon?: string } | undefined;
  };
}

function makeItem(overrides: Partial<MessageItemComponent> = {}): {
  component: MessageItemComponent;
  internals: MessageItemInternals;
} {
  const component = Object.create(MessageItemComponent.prototype) as MessageItemComponent;
  Object.assign(component, {
    message: { Role: 'AI', Status: 'Complete', AgentID: 'agent-1', Agent: 'Fallback Agent' } as MJConversationDetailEntity,
    assistantAvatarUrl: null,
    AssistantAvatarFailed: false,
    ...overrides,
  });
  return { component, internals: component as unknown as MessageItemInternals };
}

describe('MessageItemComponent mention, permission, and URL resilience (MJ-P2-1)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('compares agent configId against defaultPreset.ID case-insensitively with UUIDsEqual', () => {
    const defaultPreset = {
      ID: 'AAAAAAAA-1111-2222-3333-444444444444',
      Name: 'Standard',
      IsDefault: true,
    } as MJAIAgentConfigurationEntity;
    const altPreset = {
      ID: 'BBBBBBBB-1111-2222-3333-444444444444',
      Name: 'High Power',
      IsDefault: false,
    } as MJAIAgentConfigurationEntity;

    vi.spyOn(AIEngineBase.Instance, 'GetAgentConfigurationPresets').mockReturnValue([defaultPreset, altPreset]);
    vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockReturnValue([]);

    const { internals } = makeItem();
    const agents: AgentStub[] = [{ ID: 'agent-1', Name: 'Sage', IconClass: 'fa-solid fa-robot', LogoURL: null }];

    // Same UUID in lowercase MUST still match default and suppress .preset-indicator
    const defaultHtml = internals.renderMentionHTML(
      {
        type: 'agent',
        id: 'agent-1',
        name: 'Sage',
        configId: defaultPreset.ID.toLowerCase(),
        config: 'Standard',
      },
      agents,
      []
    );
    expect(defaultHtml).not.toContain('preset-indicator');

    // Non-default preset UUID renders .preset-indicator
    const altHtml = internals.renderMentionHTML(
      {
        type: 'agent',
        id: 'agent-1',
        name: 'Sage',
        configId: altPreset.ID.toLowerCase(),
        config: 'High Power',
      },
      agents,
      []
    );
    expect(altHtml).toContain('<span class="preset-indicator">High Power</span>');
  });

  it('keeps raw content.config fallback when GetAgentConfigurationPresets throws PermissionConstrainedError or agent is unavailable', () => {
    vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockReturnValue([]);
    vi.spyOn(AIEngineBase.Instance, 'GetAgentConfigurationPresets').mockImplementation(() => {
      throw new PermissionConstrainedError('AIEngineBase', ['MJ: AI Agent Configurations']);
    });

    const { internals } = makeItem();
    const agents: AgentStub[] = [{ ID: 'agent-1', Name: 'Sage', IconClass: 'fa-solid fa-robot', LogoURL: null }];

    const constrainedHtml = internals.renderMentionHTML(
      {
        type: 'agent',
        id: 'agent-1',
        name: 'Sage',
        configId: 'cfg-1',
        config: 'Deep Think',
      },
      agents,
      []
    );
    expect(constrainedHtml).toContain('<span class="preset-indicator">Deep Think</span>');

    // Agent unavailable (empty agents array + empty ReadableAgents) also preserves raw content.config
    const unavailableAgentHtml = internals.renderMentionHTML(
      {
        type: 'agent',
        id: 'missing-agent',
        name: 'Restricted Sage',
        configId: 'cfg-2',
        config: 'Fast',
      },
      [],
      []
    );
    expect(unavailableAgentHtml).toContain('Restricted Sage');
    expect(unavailableAgentHtml).toContain('<span class="preset-indicator">Fast</span>');
  });

  it('handles PermissionConstrainedError gracefully on Skills, ReadableAgents, and ResolveAgentPersona', () => {
    vi.spyOn(AIEngineBase.Instance, 'Skills', 'get').mockImplementation((): MJAISkillEntity[] => {
      throw new PermissionConstrainedError('AIEngineBase', ['MJ: AI Skills']);
    });
    vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockImplementation(() => {
      throw new PermissionConstrainedError('AIEngineBase', ['MJ: AI Agents']);
    });
    vi.spyOn(AIEngineBase.Instance, 'ResolveAgentPersona').mockImplementation(() => {
      throw new PermissionConstrainedError('AIEngineBase', ['MJ: AI Agent Personas']);
    });

    const { component, internals } = makeItem();

    // Skill mention degrades to token name + default icon instead of throwing
    const skillHtml = internals.renderMentionHTML(
      { type: 'skill', id: 'skill-1', name: 'Summarize' },
      [],
      []
    );
    expect(skillHtml).toContain('Summarize');
    expect(skillHtml).toContain('fa-wand-magic-sparkles');

    // EffectiveAssistantAvatarUrl catches ResolveAgentPersona + ReadableAgents errors
    expect(component.EffectiveAssistantAvatarUrl).toBeNull();

    // engineAgentInfo falls back to denormalized message.Agent
    expect(internals.engineAgentInfo).toEqual({
      name: 'Fallback Agent',
      iconClass: 'fa-robot',
      role: 'AI Assistant',
    });
  });

  it('resolves agent icon and logo from AIEngineBase.Instance.ReadableAgents when agents list lacks the agent', () => {
    vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockReturnValue([
      {
        ID: 'AGENT-FROM-ENGINE',
        Name: 'Engine Agent',
        IconClass: 'fa-solid fa-bolt',
        LogoURL: 'https://cdn.example.com/agent.png',
      } as never,
    ]);

    const { internals } = makeItem();
    const html = internals.renderMentionHTML(
      { type: 'agent', id: 'agent-from-engine', name: 'Old Name' },
      [],
      []
    );
    expect(html).toContain('Engine Agent');
    expect(html).toContain('<img src="https://cdn.example.com/agent.png"');
  });

  it('guards non-string content.config and content.entityName without throwing', () => {
    vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockReturnValue([]);
    vi.spyOn(AIEngineBase.Instance, 'GetAgentConfigurationPresets').mockReturnValue([]);

    const { component, internals } = makeItem();
    Object.defineProperty(component, 'ProviderToUse', {
      value: { EntityByName: () => undefined },
      configurable: true,
    });

    expect(() =>
      internals.renderMentionHTML(
        {
          type: 'agent',
          id: 'agent-1',
          name: 'Sage',
          configId: 'cfg-1',
          config: 12345,
        },
        [{ ID: 'agent-1', Name: 'Sage' }],
        []
      )
    ).not.toThrow();

    const recordHtml = internals.renderMentionHTML(
      {
        type: 'record',
        id: 'rec-1',
        name: 'Acme',
        entityName: { bad: 'object' },
      },
      [],
      []
    );
    expect(recordHtml).toContain('Acme');
    expect(recordHtml).not.toContain('data-record-entity');
  });

  it('validates logoURL scheme (https, http, relative /, data:image/) before emitting <img src>', () => {
    vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockReturnValue([]);
    const { internals } = makeItem();

    const allowedUrls = [
      'https://cdn.example.com/bot.png',
      'http://localhost:4201/bot.png',
      '/assets/images/bot.png',
      'data:image/png;base64,iVBORw0KGgo=',
    ];
    for (const url of allowedUrls) {
      const html = internals.renderMentionHTML(
        { type: 'agent', id: 'a1', name: 'Bot' },
        [{ ID: 'a1', Name: 'Bot', IconClass: 'fa-solid fa-robot', LogoURL: url }],
        []
      );
      expect(html).toContain('<img src="');
    }

    const blockedUrls = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '//evil.example.com/bot.png',
      'https://evil.example.com/\nbot.png',
    ];
    for (const url of blockedUrls) {
      const html = internals.renderMentionHTML(
        { type: 'agent', id: 'a1', name: 'Bot' },
        [{ ID: 'a1', Name: 'Bot', IconClass: 'fa-solid fa-robot', LogoURL: url }],
        []
      );
      expect(html).not.toContain('<img ');
      expect(html).toContain('fa-solid fa-robot');
    }
  });
});
