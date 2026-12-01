export * from './AIProviderHelpers';
export * from './ComponentSpecParser';
export * from './ComponentMetadataEdgeProvider';
export * from './ActionMetadataEdgeProvider';
export * from './AISkillMetadataEdgeProvider';
export * from './FlowAgentEdgeProvider';
export * from './TagEdgeProvider';

import { LoadComponentMetadataEdgeProvider } from './ComponentMetadataEdgeProvider';
import { LoadActionMetadataEdgeProvider } from './ActionMetadataEdgeProvider';
import { LoadAISkillMetadataEdgeProvider } from './AISkillMetadataEdgeProvider';
import { LoadFlowAgentEdgeProvider } from './FlowAgentEdgeProvider';
import { LoadTagEdgeProvider } from './TagEdgeProvider';

/**
 * Tree-shaking anchor registering the Wave 2 (U2 + D22) derived {@link BaseGraphEdgeProvider}
 * subclasses: components, approved actions, active skills, saved flow agents, and derived tags.
 */
export function LoadU2GraphEdgeProviders(): void {
    LoadComponentMetadataEdgeProvider();
    LoadActionMetadataEdgeProvider();
    LoadAISkillMetadataEdgeProvider();
    LoadFlowAgentEdgeProvider();
    LoadTagEdgeProvider();
}
