# Lean Loop: what MJ's agent harness should learn from Freehand and fx

**Status:** Plan only. No code in this PR.
**Audience:** MJ agent-framework contributors, and Boston for the sandbox and Agent Substrate track.
**Checked against:** `next` at `9ada4fc17` (2026-12-04), open PRs as of 2026-12-05, fx at `b2576ca` (2026-12-04).

## 1. Why this plan exists

Two outside signals point the same way.

- **Freehand** ([arXiv 2612.02442](https://arxiv.org/abs/2612.02442), Microsoft Research, December 2026) gives the model a ~200-word prompt that only describes the runtime, one `bash` tool whose timeout the model sets, its own history as an editable file, and a one-line meter after every turn (context size, tokens, cost, elapsed time). On frontier models it beat Codex, Claude Code and Gemini CLI in all 11 settings: +5.1 points on average at 49% lower cost per task. On lower-tier models the order reversed, and the first-party harnesses won by 5 to 7 points.
- **fx** ([vercel-labs/fx](https://github.com/vercel-labs/fx), Vercel Labs, experimental) is a small native coding agent that takes a middle path. Its whole system prompt (`src/builtins/system_prompt.md`) is about 1,025 words of behaviour and safety norms with no procedure. It keeps typed tools, loads skill instructions and MCP tool schemas only when the model asks for them, checks risky actions with a separate classifier model at execution time, and compacts history without losing it: older turns get handles (`M12`, `T12`) and the agent can read the full text back with `read_tool_result`.

The paper's own conclusion is the one that matters for MJ: **permissions, sandboxing and total budgets stay with the host. They limit what an agent may do, not how it should solve the task.** MJ's governance is already boundaries of that kind. What the evidence questions is the large layer of *how to act* instructions and runtime interventions around the loop.

## 2. What does not change

These are boundaries, not presets, and are out of scope:

- Row-level security, entity and field permissions, action authorization, `PayloadManager` path ACLs.
- Budgets (`AgentTreeBudgetTracker`, `BudgetEnforcementGuard`), Plan Mode, approval through `MJ: AI Agent Requests`, run-step audit.
- The AgentHarness single authority channel: a harness reasons freely, but every write comes back through the Loop's validated next-step envelope, and MCP loopback stays read-only (`guides/AGENT_HARNESS_GUIDE.md` §1).
- **Canon.** Canon stays governed, harness-pushed context with visibility checks, citations and telemetry (`packages/AI/Agents/src/canon/CanonContextResolver.ts`). The paper tested no governed knowledge, so it is no evidence either way. §5 Phase 4 only *measures* whether pushed concepts are used.

Nothing in this plan removes a guard. Every change is opt-in behind a profile until the evaluation in Phase 0 says otherwise.

## 3. Where MJ stands today

| Axis | Freehand | fx | MJ `next` today |
|---|---|---|---|
| **Prompt** | ~200 words, describes the runtime only | ~1,025 words of norms, no procedure | `metadata/prompts/templates/system/loop-agent-type-system-prompt.template.md` is **9,752 words / 1,011 lines**: ForEach/While syntax, response forms, artifact lifecycle, decisions, commands, a "CRITICAL" block. 13 `include*Docs` flags gate sections, so the rendered size varies per agent. **Not yet measured per agent.** |
| **Runtime interventions** | None | Safety classifier at execution time | `helpers/limits/AgentStuckDetector.ts` injects course-correction directives; `FastConvergenceJudge.ts`, `DeterministicProgressDetector.ts`, `catalog-narrowing.ts` are the same family. The paper measured this kind of runtime reminder as harmful on frontier models. |
| **Acting** | One `bash`, model-set timeout (1 s to 24 h) | Typed tools plus shell; MCP schemas load on demand | A curated vocabulary of typed actions (537 in `metadata/actions`). `Execute Code` exists, but agent-written code **cannot reach MJ data**: `execute-code.action.ts` wires no bridge handlers. `RuntimeActionBridge` (`packages/Actions/RuntimeHost`) gives sandboxed code `RunView` and actions under `contextUser`, but only for Runtime-type actions. |
| **Memory** | Model edits its own transcript | Threshold compaction (80% default) that keeps every turn on disk with a handle | Threshold compaction (`ConversationCompactionManager.ts`). Loop results disappear after one turn: template line 472, "if you don't store what you need now, you lose it forever". `ScratchpadManager.ts` and `ActionResultSpilloverManager.ts` already point the right way. |
| **Meter** | Every turn | Status shown to the user | `<mj-runtime-state>` carries date, scratchpad and payload. Budget trackers enforce spend but nothing found shows it to the model (grep only; confirm in Phase 1). |
| **Guarding risky actions** | Left to the sandbox | Separate classifier model checks the exact action | Permissions and Plan Mode. The always-on plan proposes an Auto-Review judge (`guides/ALWAYS_ON_AGENT_HARNESS_AND_CORE_PRIMITIVES_PLAN.md`, Primitive 3), which is fx's model. |

## 4. Related open PRs

- **#4953, hardening code execution and harness sandboxes** (opened 2026-10-01). Its fixes are still needed on `next` and none has landed:
  - `packages/Actions/CodeExecution/src/WorkerPool.ts:130` still forks workers with no `env` option, so they inherit MJAPI's whole `process.env`, database credentials and vendor keys included.
  - `worker.ts:136-137` still takes `timeoutSeconds` and `memoryLimitMB` from the caller with no upper bound.
  - `DockerSandboxProvider.ts` still maps `mcp-only` and `allowlist` to a bridge network without enforcing them.

  The branch is **10,921 commits behind `next`**. Since it was opened, `packages/AI/AgentHarness` has taken 53 commits, `CodeExecution` 20 and `RuntimeHost` 16, including a cloud harness, `CloudSandboxProvider`, local attach workspaces and `MaxTimePerRun` enforcement. Its `BaseSandboxProvider` refactor will not apply cleanly to today's `ISandboxProvider` set. It needs re-basing or redoing against current code before anyone evaluates it. Its 1–120 s clamp is right as a security bound, but long work should become an async job the model waits on (Phase 3) rather than a raised clamp.
- **#6515, Agent Substrate integration plan.** Kubernetes-native sandbox runtime with snapshot suspend and resume and enforced default-deny egress. Changes *where* code runs, not the logical design here: a sandbox provider behind `ISandboxProvider`.
- **#6589, catalog-fit decisions for action and skill suggestions (plan only).** Goes the other way from Freehand on tools (better routing among many, not fewer tools). fx's lazy schemas suggest a middle ground. Phase 0 should tell us which matters for our catalog.

## 5. The plan

### Phase 0: measure before changing anything

1. **Rendered prompt census.** For each shipped agent, render the Loop system prompt with its real flags and record words and tokens. Replaces the template count above with real numbers.
2. **Ablation on our own suites.** Run the Live Model integration tests and agent test suites with:
   - prompt: current versus a short descriptive prompt (target under ~1,000 words, fx-sized; under ~300 as a stretch arm);
   - runtime interventions: stuck-detector directives on versus off (the hard pause stays as a boundary in both arms);
   - model tier: Fast, Standard, High Power.

   Record score, prompt and total tokens, cost, wall time and turns. **Freehand predicts the short prompt wins on High Power and loses on Fast.** No difference anywhere means the prompt is not our bottleneck, and we stop there.

### Phase 1: cheap changes, off by default

- **Meter.** Add one line to `<mj-runtime-state>`: context tokens, run cost so far, budget remaining in the agent tree, elapsed time. State only, already the last fragment, so prompt caching is unaffected.
- **Frontier profile.** An agent- or model-tier setting that turns most `include*Docs` flags off, uses native tool calling only, and disables the advisory directives. Ship it disabled. Enable per agent only where Phase 0 shows a win.
- **Lossless loop results.** Replace "lose it forever" with fx's pattern: give each loop result and compacted turn a handle, keep the full text in spillover or run steps, and let the model read it back by handle.

### Phase 2: finish the fence (Boston's track)

- Re-base or redo #4953 on current `next`: worker env allowlist, limit clamps, enforced egress, keys kept out of the sandbox.
- Fold in the Substrate provider from #6515 as another `ISandboxProvider`.
- Red-team it before Phase 3 depends on it: planted-secret test, egress test, timeout and memory abuse.

### Phase 3: governed code as the main primitive for frontier agents

Freehand's biggest gain came from the model writing one script instead of chaining dozens of tool calls. MJ's version:

- One sandboxed code tool whose **only** reach into data is `RuntimeActionBridge`: `RunView`/`RunViews`, entity reads and writes, and actions under the run's `contextUser`. Writes still pass action authorization, entity validation, row-level security and Plan Mode.
- The model sets the timeout up to a ceiling. Work that needs longer becomes an async job with a handle the model can wait on or poll.
- Starts as a frontier-profile capability only. The typed action catalog stays for everything else.

### Phase 4: experiments that need Phase 0 data first

- **Context levers.** Let the model drop or stub its own earlier tool results, with originals kept for audit. Never rewrite the audited transcript. Cost-only in the paper (7–19%), so lowest priority.
- **Canon pull versus push.** Compare `Injected` and `Cited` counts in `MJ: AI Agent Context Items` telemetry. If many injected concepts are never cited, test a pull tool beside the existing push. Canon's governance is unchanged either way.
- **fx as a harness.** `libfx` runs fx's agent core in Node with your own tools, and the AI SDK ships an fx harness adapter. Worth one spike as an AgentHarness adapter. fx is experimental and releases often, so pin a version.

## 6. Boston: the sandbox and Substrate track

Boston is starting on Agent Substrate and the Kubernetes work, which is the Phase 2 fence. Suggested scope while she does:

1. Bring #4953 up to date with current `next` (or replace it), keeping its tests.
2. Stand the Substrate provider up behind `ISandboxProvider` and run the red-team checks in Phase 2.
3. Once the fence holds, try a Phase 3 prototype on one internal agent: the code tool plus `RuntimeActionBridge`, with the meter on.
4. Report back with: which checks pass on which provider, cold-start and resume times, and turns, tokens and cost for the prototype against the same agent on the current Loop.

Kubernetes changes where the sandbox runs. It does not change the logical design here, so this track can go ahead in parallel with Phases 0 and 1.

## 7. What would prove this right or wrong

| Claim | Right if | Wrong if |
|---|---|---|
| Our prompt is a cage on frontier models | Short-prompt arm scores the same or better on High Power at lower cost | No difference, or worse on High Power |
| Scaffolding still helps cheap models | Short-prompt arm loses on Fast | It wins on Fast too, in which case slim down everywhere |
| Governed code beats tool chaining | Fewer turns and tokens on multi-record tasks, no rise in permission denials or audit gaps | More failures, or denials the typed actions avoided |
| The meter helps | Fewer budget-guard terminations and less threshold compaction | No change |

## 8. Limits of the outside evidence

- Freehand's tasks run in throwaway containers with automatic verifiers. MJ agents make irreversible writes to shared business data with people involved. Failure is free in the benchmarks and not here, so Plan Mode and approvals stay whatever the scores say.
- It is a preprint evaluated by the harness's authors and not yet replicated.
- Self-managed memory moved accuracy by nothing; only cost changed.
- fx is experimental and a coding CLI, not a governed business platform.

## 9. Sources

- Zeng et al., *Freehand: The Bitter Lesson Comes to Agent Harnesses*, arXiv 2612.02442: §3, Figure 4, Figure 5, Appendix B (the verbatim prompt).
- vercel-labs/fx at `b2576ca`: `README.md`, `src/builtins/system_prompt.md`, `src/core/compactor/`, `src/core/permissions/auto_classifier.zig`.
- MJ `next` at `9ada4fc17`: the files cited inline.
- Open PRs #4953, #6515, #6589.
