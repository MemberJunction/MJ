/**
 * Pure L0 Smart 3-Tier Agent Grouping & Provider Recommendation Engine.
 *
 * Organizes the Access & Bindings drawer into three high-signal tiers:
 * 1. BOUND — pinned at the top (includes active & paused bindings)
 * 2. RECOMMENDED FOR <PROVIDER> — personal agents owned by the signed-in user PLUS
 *    agents whose actions, skills, name, or description relate to the account type
 * 3. ALL OTHER AGENTS — collapsed by default, auto-expands when searching
 */

import { BuildTargetBindingKey, IdsEqual } from './id-compare.js';
import type {
  BindingTargetDescriptor,
  ConnectedAccountDescriptor,
  DrawerTargetItemView,
  GroupedDrawerAgentsResult,
  GroupedDrawerApplicationsResult,
  RecommendationReason,
  TargetBindingState,
} from './types.js';

/** Maximum number of reason chips displayed beneath a recommended agent row. */
const MAX_REASON_CHIPS_PER_AGENT = 2; // Keeps cards visually clean and matches approved UX layout
/** Base priority score awarded when an agent is owned by the signed-in user. */
const PERSONAL_AGENT_SCORE = 100; // Ensures user's own personal agents sort first in Recommended
/** Priority score awarded for each distinct capability match against the provider. */
const CAPABILITY_MATCH_SCORE = 25; // Ranks multi-capability matches above single-signal matches

interface CapabilityRule {
  Label: string;
  Keywords: readonly string[];
}

interface ProviderProfile {
  ProviderMatchers: readonly string[];
  Capabilities: readonly CapabilityRule[];
}

const PROVIDER_PROFILES: readonly ProviderProfile[] = [
  {
    ProviderMatchers: ['microsoft', 'm365', 'office365', 'outlook', 'exchange', 'teams'],
    Capabilities: [
      {
        Label: 'Uses Mail & Calendar',
        Keywords: [
          'mail',
          'email',
          'outlook',
          'inbox',
          'calendar',
          'schedule',
          'scheduler',
          'chief of staff',
          'executive assistant',
          'briefing',
          'triage',
        ],
      },
      {
        Label: 'Uses Meetings & Transcripts',
        Keywords: ['meeting', 'transcript', 'recap', 'agenda', 'follow-up', 'followup'],
      },
      {
        Label: 'Uses Teams',
        Keywords: ['teams', 'chat', 'channel', 'direct message', 'microsoft 365', 'm365'],
      },
    ],
  },
  {
    ProviderMatchers: ['google', 'gmail', 'gsuite', 'workspace'],
    Capabilities: [
      {
        Label: 'Uses Mail & Calendar',
        Keywords: [
          'gmail',
          'mail',
          'email',
          'inbox',
          'calendar',
          'schedule',
          'scheduler',
          'chief of staff',
          'executive assistant',
          'briefing',
          'triage',
        ],
      },
      {
        Label: 'Uses Meetings & Transcripts',
        Keywords: ['meet', 'meeting', 'transcript', 'recap', 'agenda', 'follow-up'],
      },
      {
        Label: 'Uses Drive & Chat',
        Keywords: ['google', 'drive', 'docs', 'sheets', 'chat', 'space'],
      },
    ],
  },
  {
    ProviderMatchers: ['slack'],
    Capabilities: [
      {
        Label: 'Uses Slack Channels',
        Keywords: ['slack', 'channel', 'messaging', 'dm', 'chat', 'chief of staff', 'briefing', 'standup'],
      },
      {
        Label: 'Uses Team Updates',
        Keywords: ['incident', 'triage', 'follow-up', 'executive assistant', 'sales'],
      },
    ],
  },
  {
    ProviderMatchers: ['zoom'],
    Capabilities: [
      {
        Label: 'Uses Meetings & Transcripts',
        Keywords: [
          'zoom',
          'meeting',
          'transcript',
          'recording',
          'recap',
          'agenda',
          'calendar',
          'scheduler',
          'chief of staff',
          'follow-up',
        ],
      },
    ],
  },
  {
    ProviderMatchers: ['github', 'gitlab', 'bitbucket'],
    Capabilities: [
      {
        Label: 'Uses Code & PRs',
        Keywords: ['github', 'git', 'pull request', 'pr ', 'code', 'repo', 'issue', 'release', 'commit', 'devops'],
      },
    ],
  },
  {
    ProviderMatchers: ['salesforce', 'hubspot', 'crm', 'dynamics'],
    Capabilities: [
      {
        Label: 'Uses CRM Data',
        Keywords: ['crm', 'salesforce', 'hubspot', 'sales', 'lead', 'deal', 'renewal', 'account', 'pipeline'],
      },
    ],
  },
  {
    ProviderMatchers: ['jira', 'linear', 'asana', 'monday'],
    Capabilities: [
      {
        Label: 'Uses Issues & Projects',
        Keywords: ['jira', 'linear', 'asana', 'ticket', 'sprint', 'issue', 'project', 'bug', 'roadmap'],
      },
    ],
  },
];

/** Result of evaluating whether a single agent is recommended for a connected account. */
export interface AgentRecommendationEvaluation {
  IsRecommended: boolean;
  Score: number;
  Reasons: RecommendationReason[];
}

/** Builds a normalized searchable text blob from an agent's name, subtitle, actions, skills, and tags. */
function buildAgentSignalCorpus(agent: BindingTargetDescriptor): string {
  const parts: string[] = [
    agent.Name,
    agent.Subtitle ?? '',
    ...(agent.ActionNames ?? []),
    ...(agent.SkillNames ?? []),
    ...(agent.Tags ?? []),
  ];
  return ` ${parts.join(' ').toLowerCase()} `;
}

/** Checks whether any keyword appears in the normalized corpus (word-boundary aware for short tokens). */
function corpusMatchesAnyKeyword(corpus: string, keywords: readonly string[]): boolean {
  for (const kw of keywords) {
    const clean = kw.trim().toLowerCase();
    if (!clean) {
      continue;
    }
    if (clean.length <= 3) {
      const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`, 'i').test(corpus)) {
        return true;
      }
    } else if (corpus.includes(clean)) {
      return true;
    }
  }
  return false;
}

/** Resolves the matching provider profile for an account, if one is defined. */
function resolveProviderProfile(account: ConnectedAccountDescriptor): ProviderProfile | null {
  const haystack = `${account.ProviderCode} ${account.ProviderName} ${account.ProviderCategory ?? ''}`.toLowerCase();
  for (const profile of PROVIDER_PROFILES) {
    if (profile.ProviderMatchers.some((token) => haystack.includes(token))) {
      return profile;
    }
  }
  return null;
}

/** Extracts fallback keywords from an unknown provider's own name and scope labels. */
function collectFallbackProviderKeywords(account: ConnectedAccountDescriptor): string[] {
  const tokens = new Set<string>();
  const addWords = (text: string | null | undefined): void => {
    if (!text) {
      return;
    }
    for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
      if (raw.length >= 4 && !['read', 'write', 'only', 'user', 'basic', 'list', 'profile', 'access'].includes(raw)) {
        tokens.add(raw);
      }
    }
  };
  addWords(account.ProviderName);
  addWords(account.ProviderCode);
  for (const sc of account.AvailableScopes) {
    addWords(sc.Label);
  }
  return Array.from(tokens);
}

/**
 * Evaluates whether `agent` should appear in the `RECOMMENDED FOR <PROVIDER>` tier
 * along with subtle, human-readable reason tags.
 */
export function EvaluateAgentRecommendation(
  agent: BindingTargetDescriptor,
  account: ConnectedAccountDescriptor | null,
  currentUserId: string | null,
): AgentRecommendationEvaluation {
  const reasons: RecommendationReason[] = [];
  let score = 0;

  const isPersonal =
    Boolean(agent.IsPersonal) ||
    Boolean(currentUserId && agent.OwnerUserId && IdsEqual(agent.OwnerUserId, currentUserId));

  if (isPersonal) {
    reasons.push({ Label: 'Your personal agent', Kind: 'personal' });
    score += PERSONAL_AGENT_SCORE;
  }

  if (account) {
    const corpus = buildAgentSignalCorpus(agent);
    const profile = resolveProviderProfile(account);

    if (profile) {
      for (const capability of profile.Capabilities) {
        if (corpusMatchesAnyKeyword(corpus, capability.Keywords)) {
          reasons.push({ Label: capability.Label, Kind: 'match' });
          score += CAPABILITY_MATCH_SCORE;
        }
      }
    } else {
      const fallbackKeywords = collectFallbackProviderKeywords(account);
      if (fallbackKeywords.length > 0 && corpusMatchesAnyKeyword(corpus, fallbackKeywords)) {
        reasons.push({ Label: `Matches ${account.ProviderName}`, Kind: 'match' });
        score += CAPABILITY_MATCH_SCORE;
      }
    }
  }

  return {
    IsRecommended: reasons.length > 0,
    Score: score,
    Reasons: reasons.slice(0, MAX_REASON_CHIPS_PER_AGENT),
  };
}

/** Returns `true` when `target` or its recommendation reasons match `searchQuery`. */
export function MatchesBindingSearchQuery(
  target: BindingTargetDescriptor,
  reasons: readonly RecommendationReason[],
  searchQuery: string,
): boolean {
  const q = searchQuery.trim().toLowerCase();
  if (!q) {
    return true;
  }
  const haystack = [
    target.Name,
    target.BadgeLabel ?? '',
    target.Subtitle ?? '',
    ...reasons.map((r) => r.Label),
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}

function defaultUnboundState(target: BindingTargetDescriptor): TargetBindingState {
  return {
    TargetId: target.Id,
    Kind: target.Kind,
    BindingId: null,
    IsBound: false,
    IsEnabled: true,
    AllowedScopes: null,
  };
}

function sortDrawerItems(a: DrawerTargetItemView, b: DrawerTargetItemView): number {
  if (a.RecommendationScore !== b.RecommendationScore) {
    return b.RecommendationScore - a.RecommendationScore;
  }
  const aPersonal = a.Target.IsPersonal ? 0 : 1;
  const bPersonal = b.Target.IsPersonal ? 0 : 1;
  if (aPersonal !== bPersonal) {
    return aPersonal - bPersonal;
  }
  return a.Target.Name.localeCompare(b.Target.Name);
}

/**
 * Computes the Smart 3-Tier grouping (`BOUND`, `RECOMMENDED FOR <PROVIDER>`, `ALL OTHER AGENTS`)
 * for the Access & Bindings drawer's AI Agents tab.
 */
export function GroupDrawerAgents(params: {
  Agents: readonly BindingTargetDescriptor[];
  BindingsByKey: ReadonlyMap<string, TargetBindingState>;
  Account: ConnectedAccountDescriptor | null;
  CurrentUserId: string | null;
  SearchQuery: string;
}): GroupedDrawerAgentsResult {
  const { Agents, BindingsByKey, Account, CurrentUserId, SearchQuery } = params;
  const hasSearchQuery = SearchQuery.trim().length > 0;
  const bound: DrawerTargetItemView[] = [];
  const recommended: DrawerTargetItemView[] = [];
  const other: DrawerTargetItemView[] = [];
  let totalBoundCount = 0;

  for (const agent of Agents) {
    const key = BuildTargetBindingKey('agent', agent.Id);
    const binding = BindingsByKey.get(key) ?? defaultUnboundState(agent);
    if (binding.IsBound) {
      totalBoundCount += 1;
    }

    const evaluation = EvaluateAgentRecommendation(agent, Account, CurrentUserId);
    if (!MatchesBindingSearchQuery(agent, evaluation.Reasons, SearchQuery)) {
      continue;
    }

    const view: DrawerTargetItemView = {
      Target: agent,
      Binding: binding,
      IsRecommended: evaluation.IsRecommended,
      RecommendationScore: evaluation.Score,
      Reasons: evaluation.Reasons,
    };

    if (binding.IsBound) {
      bound.push(view);
    } else if (evaluation.IsRecommended) {
      recommended.push(view);
    } else {
      other.push(view);
    }
  }

  bound.sort(sortDrawerItems);
  recommended.sort(sortDrawerItems);
  other.sort((a, b) => a.Target.Name.localeCompare(b.Target.Name));

  return {
    Bound: bound,
    Recommended: recommended,
    Other: other,
    TotalCount: Agents.length,
    TotalBoundCount: totalBoundCount,
    AllBoundPaused: bound.length > 0 && bound.every((item) => !item.Binding.IsEnabled),
    HasSearchQuery: hasSearchQuery,
  };
}

/**
 * Computes the 2-tier grouping (`BOUND`, `AVAILABLE APPLICATIONS`) for the Applications tab.
 */
export function GroupDrawerApplications(params: {
  Applications: readonly BindingTargetDescriptor[];
  BindingsByKey: ReadonlyMap<string, TargetBindingState>;
  SearchQuery: string;
}): GroupedDrawerApplicationsResult {
  const { Applications, BindingsByKey, SearchQuery } = params;
  const hasSearchQuery = SearchQuery.trim().length > 0;
  const bound: DrawerTargetItemView[] = [];
  const available: DrawerTargetItemView[] = [];
  let totalBoundCount = 0;

  for (const app of Applications) {
    const key = BuildTargetBindingKey('application', app.Id);
    const binding = BindingsByKey.get(key) ?? defaultUnboundState(app);
    if (binding.IsBound) {
      totalBoundCount += 1;
    }

    if (!MatchesBindingSearchQuery(app, [], SearchQuery)) {
      continue;
    }

    const view: DrawerTargetItemView = {
      Target: app,
      Binding: binding,
      IsRecommended: false,
      RecommendationScore: 0,
      Reasons: [],
    };

    if (binding.IsBound) {
      bound.push(view);
    } else {
      available.push(view);
    }
  }

  bound.sort((a, b) => a.Target.Name.localeCompare(b.Target.Name));
  available.sort((a, b) => a.Target.Name.localeCompare(b.Target.Name));

  return {
    Bound: bound,
    Available: available,
    TotalCount: Applications.length,
    TotalBoundCount: totalBoundCount,
    AllBoundPaused: bound.length > 0 && bound.every((item) => !item.Binding.IsEnabled),
    HasSearchQuery: hasSearchQuery,
  };
}
