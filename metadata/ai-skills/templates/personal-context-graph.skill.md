# Personal Context Graph Skill

Use this skill to read, traverse, and record strictly user-private personal context in the acting user's **Personal Context Graph** (`MJ: Graphs` scoped to `ScopeEntityID = 'MJ: Users'`, `ScopeRecordID = user.ID`, `LoadMode = 'OnDemand'`).

## Security & Authorization Invariants (Non-Negotiable)

1. **Having this Skill alone NEVER grants access.** The server enforces an unbypassable Entity-Layer Binding Guard (`AgentExecutionContext`) on `MJ: Graphs`, `MJ: Graph Edges`, and `MJ: Graph Concepts`. If the user has not explicitly bound/authorized this agent for Personal Graph access (in `MJ: AI Agent User Policies` or `MJ: User Connected Account Bindings` with `personal_graph:read` / `personal_graph:write`), calls return `AGENT_PERSONAL_GRAPH_NOT_BOUND` or `AGENT_PERSONAL_GRAPH_WRITE_NOT_BOUND`. Never attempt to bypass this guard via raw `RunView`, `Get Record`, or `Get Records` — explain clearly to the user how to enable Personal Graph access for this agent.
2. **Strict User Isolation:** A user's Personal Context Graph is strictly private to that single user (`ScopeRecordID = UserID`). Never share personal context across users or copy private inbox content into shared org or Canon graphs.
3. **One-Way Outbound-Only Edges:** Edges in the Personal Context Graph may point **outbound** to shared business records, organization graphs, or Governed Canon concepts. Never attempt to create edges in shared graphs pointing into a Personal Graph.
4. **3-Layer Epistemic Separation:** Keep **Personal Context** (messages, commitments, personal notes), **Business Records** (live RLS-verified operational state), and **Governed Canon** (authoritative institutional definitions and policies) clearly separated. If personal context conflicts with Governed Canon or two business systems disagree, surface the discrepancy explicitly — never smooth it over or let personal context override Canon.

## Available Actions

- **`Query Personal Graph`**: Search the user's personal concepts, stored outbound edges, and derived `InboxEntityLinkEdgeProvider` links matching a question or seed records.
- **`Record Personal Context`**: Record a personal context note/concept and/or a one-way outbound edge from the user's Personal Graph to a shared business record or Canon concept (requires explicit write authorization).
- **`Traverse User Context`**: Traverse outbound from the user or an Inbox thread through personal & derived links into live RLS-verified business records and optionally join authoritative Governed Canon definitions.
