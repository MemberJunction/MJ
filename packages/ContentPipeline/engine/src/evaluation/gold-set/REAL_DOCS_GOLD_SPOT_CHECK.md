# Canon Wave 0 Gold-Set 3-Document Spot-Check Sample (Findings #18 / #19)

Committed alongside `RealDocsGoldCorpus.ts` (`Version: 1.1.0`, `CorpusName: Canon-Wave0-RealDocs-10`) as the permanent record for sponsor spot-check review (`SponsorSpotCheckStatus: 'Pending'`).

- **Drafted by:** `claude-opus-4-6` (distinct from the Wave 0 deterministic `Segment` / `Tag` / `Graph` extractor)
- **Contract edge direction:** `artifact -> concept` for `Describes`, `Defines`, `Measures`, and `Implements`; `policy/concept -> target` for `Governs`; undirected for `RelatedTo`.
- **Synonyms:** genuine concept aliases only (no literal document section headings).

---

## 1. `real-doc-01-agent-permissions`
- **Guide:** `guides/AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md`
- **Domain:** Governance & Policy | **Authority Tier:** `BoardPolicy`
- **Grounding targets:** `MJ: AI Agents`, `MJ: AI Agent Permissions`

### Concepts (4)
| Canonical Name | Concept Type | Synonyms |
|---|---|---|
| `Multi-Level Prototype Inheritance` | `Policy` | `BaseAgentID Inheritance`, `Prototype Inheritance` |
| `Ancestor CanRun Invariant` | `Policy` | `Fail-Closed CanRun`, `Ancestor CanRun` |
| `Row-Level Security Filters` | `Policy` | `SQL RLS`, `RLS Filters` |
| `Server-Side Entity Sandbox Guards` | `Policy` | `Entity Sandbox Guards` |

### Edges (3)
| Source | Edge Type | Target |
|---|---|---|
| `MJ: AI Agents` | `Describes` | `Multi-Level Prototype Inheritance` |
| `Ancestor CanRun Invariant` | `Governs` | `MJ: AI Agent Permissions` |
| `Row-Level Security Filters` | `Governs` | `MJ: AI Agent Permissions` |

---

## 2. `real-doc-04-alternate-base-views`
- **Guide:** `guides/ALTERNATE_BASE_VIEWS_GUIDE.md`
- **Domain:** Finance & Metrics | **Authority Tier:** `ExecutiveSOP`
- **Grounding targets:** `MJ: Entity Alternate Base Views`, `MJ: Query Entities`

### Concepts (3)
| Canonical Name | Concept Type | Synonyms |
|---|---|---|
| `Alternate Base Views` | `Term` | `ABV`, `Entity Alternate Base Views` |
| `Column Parity Contract` | `Policy` | `100% Column Parity`, `View Column Parity` |
| `Derivation Hierarchies` | `Process` | `ParentID Derivation`, `View Derivation Hierarchy` |

### Edges (2)
| Source | Edge Type | Target |
|---|---|---|
| `Column Parity Contract` | `Governs` | `MJ: Entity Alternate Base Views` |
| `MJ: Query Entities` | `Describes` | `Alternate Base Views` |

---

## 3. `real-doc-07-canon-semantic-graphs`
- **Guide:** `guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md`
- **Domain:** Products & Architecture | **Authority Tier:** `BoardPolicy`
- **Grounding targets:** `MJ: Graph Concepts`, `MJ: Graph Edges`

### Concepts (4)
| Canonical Name | Concept Type | Synonyms |
|---|---|---|
| `Semantic Graph Schema` | `Domain` | `Canon Graph Schema`, `Graph Schema` |
| `GraphStage` | `Process` | `Graph Overlay Stage`, `Pipeline Graph Stage` |
| `Executable Canon` | `Domain` | `Promoted Workflows`, `Actionable Canon` |
| `Canon-First Methodology` | `Policy` | `MJ Canon`, `Canon-First Approach` |

### Edges (3)
| Source | Edge Type | Target |
|---|---|---|
| `MJ: Graph Concepts` | `Describes` | `Semantic Graph Schema` |
| `MJ: Graph Concepts` | `Implements` | `GraphStage` |
| `MJ: Graph Edges` | `Describes` | `Semantic Graph Schema` |
