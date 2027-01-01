/*
 * Public API Surface of @memberjunction/ng-agents
 */

// Module
export * from './lib/agents.module';

// Services
export * from './lib/services/agent-permissions.service';
export * from './lib/services/skill-permissions.service';
export * from './lib/services/permission-grantee';
export * from './lib/services/create-agent.service';

// Permissions Components
export * from './lib/components/agent-permissions-panel.component';
export * from './lib/components/agent-permissions-dialog.component';

// Skill Permissions Components
export * from './lib/components/skill-permissions-panel.component';
export * from './lib/components/skill-permissions-dialog.component';

// Create Agent Components
export * from './lib/components/create-agent-panel.component';
export * from './lib/components/create-agent-dialog.component';
export * from './lib/components/create-agent-slidein.component';

// Invocations — the inverse index: everywhere an agent is invoked without a person
export * from './lib/components/agent-invocations.model';
export * from './lib/components/agent-invocations.component';
export * from './lib/components/agent-rubrics.model';
export * from './lib/components/agent-rubrics.component';

// Agent-level access summaries (root vs derived defaults, ancestor run gates)
export * from './lib/components/agent-access-summary.model';
export * from './lib/components/agent-simple-overview.component';
export * from './lib/components/agent-guided-setup-wizard.component';
export * from './lib/components/agent-setup-helper.component';
export * from './lib/components/comms-turnkey-setup.component';
export * from './lib/components/agent-rule-builder-simulator.component';
