# Canon Gold-Set 3-Document Spot-Check Sample (D49)

Committed alongside `RealDocsGoldCorpus.ts` (`Version: 1.2.0`, `CorpusName: Canon-Wave0-RealDocs-10`) reflecting the sponsor-approved D49 label corrections from PR #7002 comment `7267242773` (`SponsorSpotCheckStatus: 'Completed'`).

- **Drafted by:** `claude-opus-4-6` (distinct from Wave 0 & Wave 1b extractors)
- **Contract edge direction:** `artifact -> concept` for `Describes`, `Defines`, `Measures`, and `Implements`; `policy/concept -> target` for `Governs`; undirected for `RelatedTo`. Every edge obeys `metadata/graph-edge-type-endpoints`.
- **Synonyms:** genuine concept aliases only (no literal document section headings).

---

## 1. `real-doc-01-agent-permissions`
- **Guide:** `guides/AGENT_PERMISSIONS_AND_INHERITANCE_GUIDE.md`
- **Domain:** Governance & Policy | **Authority Tier:** `BoardPolicy`
- **Grounding targets:** `MJ: AI Agents`, `MJ: AI Agent Permissions`

### Concepts (5)
| Canonical Name | Concept Type | Synonyms |
|---|---|---|
| `Multi-Level Prototype Inheritance` | `Term` | `BaseAgentID Inheritance`, `Prototype Inheritance` |
| `Ancestor CanRun Invariant` | `Policy` | `Fail-Closed CanRun`, `Ancestor CanRun` |
| `Row-Level Security Filters` | `Policy` | `SQL RLS`, `RLS Filters` |
| `Server-Side Entity Sandbox Guards` | `Policy` | `Entity Sandbox Guards` |
| `2×2 RBAC Model` | `Policy` | — |

### Edges (5)
| Source | Edge Type | Target |
|---|---|---|
| `MJ: AI Agents` | `Describes` | `Multi-Level Prototype Inheritance` |
| `Ancestor CanRun Invariant` | `Governs` | `MJ: AI Agents` |
| `Row-Level Security Filters` | `Governs` | `MJ: AI Agents` |
| `2×2 RBAC Model` | `Governs` | `MJ: AI Agent Permissions` |
| `Server-Side Entity Sandbox Guards` | `Governs` | `MJ: AI Agents` |

---

## 2. `real-doc-04-alternate-base-views`
- **Guide:** `guides/ALTERNATE_BASE_VIEWS_GUIDE.md`
- **Domain:** Finance & Metrics | **Authority Tier:** `ExecutiveSOP`
- **Grounding targets:** `MJ: Entity Alternate Base Views`, `MJ: Query Entities`

### Concepts (4)
| Canonical Name | Concept Type | Synonyms |
|---|---|---|
| `Alternate Base Views` | `Term` | `ABV` |
| `Column Parity Contract` | `Policy` | `100% Column Parity`, `View Column Parity` |
| `Derivation Hierarchies` | `Process` | `ParentID Derivation`, `View Derivation Hierarchy` |
| `Fail-Closed View Resolution` | `Policy` | — |

### Edges (2)
| Source | Edge Type | Target |
|---|---|---|
| `Column Parity Contract` | `Governs` | `MJ: Entity Alternate Base Views` |
| `MJ: Entity Alternate Base Views` | `Describes` | `Alternate Base Views` |

---

## 3. `real-doc-07-canon-semantic-graphs`
- **Guide:** `guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md`
- **Domain:** Products & Architecture | **Authority Tier:** `BoardPolicy`
- **Grounding targets:** `MJ: Graph Concepts`, `MJ: Graph Edges`

### Concepts (6)
| Canonical Name | Concept Type | Synonyms |
|---|---|---|
| `Semantic Graph Schema` | `Domain` | `Graph Schema` |
| `GraphStage` | `Process` | `Graph Overlay Stage`, `Pipeline Graph Stage` |
| `Executable Canon` | `Domain` | — |
| `Canon-First Methodology` | `Policy` | `Canon-First Approach` |
| `Canon` | `Term` | — |
| `Artifact to Concept Edge Direction Contract` | `Policy` | — |

### Edges (3)
| Source | Edge Type | Target |
|---|---|---|
| `MJ: Graph Concepts` | `Describes` | `Semantic Graph Schema` |
| `MJ: Graph Edges` | `Describes` | `Semantic Graph Schema` |
| `Artifact to Concept Edge Direction Contract` | `Governs` | `MJ: Graph Edges` |
