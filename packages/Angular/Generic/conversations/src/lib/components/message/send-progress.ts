import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { ConversationsRuntime, MentionAutocomplete } from '@memberjunction/conversations-runtime';
import { UUIDsEqual } from '@memberjunction/global';
import type { PendingAttachment } from '@memberjunction/ng-composer';
import { ResolveAgentTurn, type AgentTurnCandidates, type AgentTurnRules } from '../../utils/agent-turn-routing';
import { ShouldRunRoutingDecision } from '../../utils/decision-routing';

/** A local send attempt. An uploading row has a provisional DetailID until its attachments succeed. */
export interface ChatSendProgress {
  AttemptID: string;
  ConversationID: string;
  UserID: string;
  BranchID?: string | null;
  Text: string;
  Attachments: PendingAttachment[];
  Stage: 'sending' | 'uploading' | 'saved' | 'routing' | 'preparing' | 'settled' | 'failed' | 'cancelled';
  /** Display only. Saved-message routing and host hooks still decide who answers. */
  ExpectedAgentID?: string;
  DetailID?: string;
  ErrorMessage?: string;
}

type FirstTurn = Pick<AgentTurnCandidates, 'HostDefaultAgentId' | 'ConversationManagerAgentId'>;
type PreviewOptions = AgentTurnRules & { Text: string } & (
  FirstTurn | { Candidates: () => AgentTurnCandidates; EnableDecisionRouting: boolean }
);

/** No history or composer exists while the empty state is creating its conversation. */
function firstTurnCandidates(options: FirstTurn & { Text: string }): AgentTurnCandidates {
  const catalog = MentionAutocomplete.Instance;
  const parsed = ConversationsRuntime.Instance.Mentions.ParseMentions(
    options.Text, catalog.GetAvailableAgents(), catalog.GetAvailableUsers()
  );
  return {
    MentionedAgentIds: parsed.mentions.filter(m => m.type === 'agent').map(m => m.id),
    MentionedUserIds: parsed.userMentions.map(m => m.id),
    ContinuityAgentId: null,
    ConversationDefaultAgentId: null,
    HostDefaultAgentId: options.HostDefaultAgentId,
    ConversationManagerAgentId: options.ConversationManagerAgentId
  };
}

/** A best-effort hint from local routing data only. Never announce a speculative decision winner. */
export function ExpectedAgentID(options: PreviewOptions): string | undefined {
  try {
    const candidates = 'Candidates' in options ? options.Candidates() : firstTurnCandidates(options);
    if ('Candidates' in options && ShouldRunRoutingDecision({
      ...candidates, Enabled: options.EnableDecisionRouting, ReplyMode: options.ReplyMode, Message: options.Text
    })) {
      return undefined;
    }
    const agents = AIEngineBase.Instance.ReadableAgents;
    const known = (id: string) => agents.some(agent => UUIDsEqual(agent.ID, id));
    const target = ResolveAgentTurn(candidates, options, known);
    return target && known(target.AgentId) ? target.AgentId : undefined;
  } catch {
    // Cold caches or an unavailable parser must never block a send.
    return undefined;
  }
}
