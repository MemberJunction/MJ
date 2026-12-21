import type { AgentComponentDefinition } from '@memberjunction/ui-primitives-core/core';
import type { TabConfig } from './tab-nav.component';

/** The same validation applies to a component command and an existing dashboard's named tool. */
function activate<T extends string>(keys: readonly T[], key: unknown, select: (tab: T) => void): boolean {
  const matches = keys.filter(tab => tab === key);
  if (matches.length !== 1) return false;
  select(matches[0]);
  return true;
}

/** Compatibility adapter for surfaces which already publish a tab-specific client tool. */
export function BuildTabNavigationTool<T extends string>(name: string, keys: readonly T[], select: (tab: T) => void) {
  return {
    Name: name,
    Description: 'Switch the active tab. Valid tabs are ' + keys.join(', ') + '.',
    ParameterSchema: { type: 'object', properties: { tab: { type: 'string', enum: [...keys] } }, required: ['tab'] },
    Handler: async (params: Record<string, unknown>) => activate(keys, params?.['tab'], select)
      ? { Success: true }
      : { Success: false, ErrorMessage: 'Invalid tab. Expected one of ' + keys.join(', ') + '.' },
  };
}

export function TabNavigationAgent(tabs: () => readonly TabConfig[], active: () => string, select: (tab: string) => void): AgentComponentDefinition {
  const keys = () => tabs().map(tab => tab.key);
  return {
    Type: 'tabs',
    Label: () => tabs().find(tab => tab.key === active())?.label ?? 'Tabs',
    Enabled: () => tabs().length > 0,
    Identity: () => JSON.stringify(keys()),
    State: () => ({ active: active(), tabs: tabs().map(({ key, label }) => ({ key, label })) }),
    Actions: () => [{
      Name: 'activate',
      Description: 'Show a tab by key.',
      Parameters: { key: { Type: 'string', Values: keys(), Required: true } },
      Execute: ({ key }) => ({ Success: activate(keys(), key, select) }),
    }],
  };
}
