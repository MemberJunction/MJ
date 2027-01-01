# @memberjunction/context-crush

## 6.3.0-edge.9

## 6.3.0-edge.8

## 6.3.0-edge.7

## 6.3.0-edge.6

## 6.3.0-edge.5

## 6.3.0-edge.4

## 6.3.0-edge.3

## 6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- 346a8d6: Content parsers read their input in linear time (CodeQL js/polynomial-redos, part of #5571). SKILL.md frontmatter, pipeline `{{ }}` templates, ContextCrush signature and whitespace passes, sentence and cell-range parsing, Loop templates, RSS/Atom item and permalink-guid extraction, vector template fields, Component Studio headings, realtime transcript markdown, whiteboard markdown export, SVG detection, React runtime error context and rgb() parsing, and connection-string redaction no longer use regexes that take quadratic time on crafted input. Results for well-formed input are unchanged.

## 6.3.0-edge.0

### Minor Changes

- 31cc053: Add durable HITL feedback and agent tree budgets, `AgentContextAssembler`, `AgentStepDispatcher`, `DurableEntityA2ATaskStore`, `TaskSecurityEnvelope` least-privilege and taint enforcement, TaskGraph saga compensation with idempotent retries, `GraphEngine` and `CanonGraphEngine` semantic graph runtime with server entity validation, `GetGraphContextAction`, `GraphSearchProvider` RRF search lane, `graphExpand` pipeline stage, and Predictive Studio shadow scoring with PSI drift detection.

### Patch Changes

- d87bb40: Declare the repo-root data (metadata/, migrations/, metadata-optional/ and other repo-root files) that these packages' tests read as a turbo `test` input, so a change to that data re-runs them instead of replaying a cached pass. Adds a package `turbo.json` to each; no runtime change.

## 6.2.0

## 6.2.0-edge.8

## 6.2.0-edge.7

## 6.2.0-edge.6

## 6.2.0-edge.5

## 6.2.0-edge.4

## 6.2.0-edge.3

## 6.2.0-edge.2

## 6.2.0-edge.1

## 6.2.0-edge.0

## 6.1.0

## 6.1.0-edge.7

## 6.1.0-edge.6

## 6.1.0-edge.5

## 6.1.0-edge.4

## 6.1.0-edge.3

## 6.1.0-edge.2

## 6.1.0-edge.1

## 6.1.0-edge.0

## 6.0.0

## 5.51.0

## 5.50.0

## 5.49.0

## 5.48.0

## 5.47.0

## 5.46.0

## 5.45.1

## 5.45.0

## 5.44.0

### Minor Changes

- d88568e: Add agent token-optimization primitives and framework wiring (Headroom-inspired).

  New package `@memberjunction/context-crush` — dependency-light, framework-agnostic token-optimization primitives:
  - `CrushJSON` / `DescribeCrush` — deterministic, byte-stable structural JSON compression (array-of-objects → columns/rows, null elision, string interning, budget guard) with a reversible legend.
  - `PartitionStablePrefix` — splits a conversation into a cache-stable prefix and a volatile tail.
  - `CrushCode` (subpath `@memberjunction/context-crush/code`) — AST-aware SQL/TypeScript reduction that preserves signatures and collapses non-focal bodies.

  `@memberjunction/ai-agents` wiring:
  - Action-result summaries structurally compress large inline JSON values — whether an output param is a raw object/array **or a JSON string** (many actions `JSON.stringify` their payload, e.g. `run-adhoc-query`'s `Results`); default on, opt out per agent via `crushActionResults: false`.
  - `pruneAndCompactExpiredMessages` now confines pruning/compaction to the volatile tail, preserving the provider KV-cache prefix; overflow recovery still reaches the prefix when required.
  - Opt-in AST reduction of large _code-string_ action results, enabled per agent type via the `crushCodeLang` prompt param (`'sql'` | `'typescript'`); not wired to any agent by default.
  - `MemoryManagerAgent` now mines failed runs for corrective `Issue`/`Context` notes (never `Constraint`), tagged `Ephemeral` so they decay unless reinforced, with full run-step observability. The selector keys on the run's own failure signals — `Status IN ('Failed','Cancelled')` **or** `Success = 0` (subsuming the safety-net and context-recovery failures the engine records as `Status='Failed'`).

  Credits the Headroom project (Apache-2.0) as the conceptual source; all primitives are independent TypeScript re-implementations.
